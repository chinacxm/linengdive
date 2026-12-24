import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveConfig } from './config.ts';
import type { LinengDiveEngine } from './engine.ts';
import { getCredentialStoreName, isKeychainSupported } from './keychain.ts';
import { getPlatformDisplayName } from './platform-adapter.ts';
import { detectInstalledCLIs } from './provider.ts';
import type { ModelProviderKind, SafetyDeciderMode } from './types.ts';

const VALID_DECIDERS: Set<SafetyDeciderMode> = new Set(['off', 'ollama', 'provider']);

const VALID_PROVIDERS: Set<ModelProviderKind> = new Set([
  'codex_cli',
  'gemini_cli',
  'agy_cli',
  'claude_cli',
  'anthropic',
  'gemini',
  'openai_compat',
  'demo',
]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_HTML_PATH = path.resolve(__dirname, './admin-ui.html');
const HELP_HTML_PATH = path.resolve(__dirname, './help-ui.html');

export interface AdminServerHandle {
  port: number;
  url: string;
  sessionToken: string;
  close(): Promise<void>;
}

function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader.trim());
}

function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(originHeader.trim());
}

function injectSessionToken(html: string, token: string): string {
  const script = `<script>window.__LD_TOKEN__=${JSON.stringify(token)};</script>`;
  return html.includes('</head>') ? html.replace('</head>', `${script}</head>`) : `${script}${html}`;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Localhost-only Web Admin Console (127.0.0.1:38420) for configuring models,
 * API keys, privacy rules, Per-App Notes, Dry-Run testing, and audit history.
 */
export async function startAdminServer(
  engine: LinengDiveEngine,
  port = engine.config.adminPort || 38420,
  opts: { sessionToken?: string; onToggleVoice?: (enabled: boolean) => Promise<{ ok: boolean; voiceActive: boolean; detail: string }> } = {},
): Promise<AdminServerHandle> {
  const sessionToken = opts.sessionToken ?? crypto.randomBytes(24).toString('hex');

  async function buildState() {
    const daemonOnline = await engine.adapter.ping().catch(() => false);
    const permissions =
      daemonOnline && engine.adapter.getPermissions
        ? await engine.adapter.getPermissions().catch(() => ({
            accessibility: false,
            screenRecording: false,
            microphone: false,
          }))
        : { accessibility: false, screenRecording: false, microphone: false };

    return {
      daemonOnline,
      platform: process.platform,
      platformLabel: getPlatformDisplayName(),
      credentialStore: getCredentialStoreName(),
      keychainEnabled: isKeychainSupported(),
      offlineSpeechSupported: Boolean(engine.adapter.listenOnce),
      permissions,
      cliAccounts: detectInstalledCLIs(),
      config: {
        language: engine.config.language ?? 'zh',
        provider: engine.config.provider,
        apiBaseUrl: engine.config.apiBaseUrl ?? '',
        hasApiKey:
          engine.config.provider === 'anthropic'
            ? Boolean(engine.config.anthropicApiKey?.trim())
            : engine.config.provider === 'openai_compat'
              ? Boolean(engine.config.openaiCompatApiKey?.trim() || engine.config.geminiApiKey?.trim())
              : Boolean(engine.config.geminiApiKey?.trim()),
        l1Model: engine.config.l1Model,
        l2Model: engine.config.l2Model,
        liveModel: engine.config.liveModel,
        liveProtocol: engine.config.liveProtocol ?? 'gemini_live',
        virtualCursorEnabled: engine.config.virtualCursorEnabled !== false,
        screenMemoryEnabled: Boolean(engine.config.screenMemoryEnabled),
        offlinePrivateMode: Boolean(engine.config.offlinePrivateMode),
        dailyBudgetUsd: engine.config.dailyBudgetUsd,
        privacyMode: engine.config.privacyMode,
        livePrivateApp: engine.config.livePrivateApp ?? '',
        highRiskConfirm: engine.config.highRiskConfirm,
        safetyDecider: engine.config.safetyDecider ?? 'off',
        safetyDeciderBaseUrl: engine.config.safetyDeciderBaseUrl ?? 'http://127.0.0.1:11434/v1',
        safetyDeciderModel: engine.config.safetyDeciderModel ?? 'qwen2.5:3b',
        appNotesEnabled: engine.config.appNotesEnabled,
        appBlacklist: engine.config.appBlacklist,
      },
      appNotes: engine.appNotes.listAll(),
      memoryCount: engine.screenMemory.count(),
      cost: engine.costTracker.getSummary(),
      traces: engine.traces.list(30),
      skills: engine.recorder.listSkills(),
    };
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const url = req.url || '/';

    // P0 Security: Block DNS rebinding & cross-origin requests
    if (!isAllowedHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden host header' });
      return;
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Forbidden cross-origin request' });
      return;
    }

    // P0 Security: Require per-session CSRF token on all mutating /api/* endpoints
    if (url.startsWith('/api/') && method !== 'GET' && method !== 'HEAD') {
      const provided = String(req.headers['x-linengdive-token'] ?? '');
      if (provided !== sessionToken) {
        sendJson(res, 401, { error: 'Missing or invalid X-Linengdive-Token' });
        return;
      }
    }

    try {
      if (method === 'GET' && (url === '/' || url === '/index.html')) {
        const html = injectSessionToken(fs.readFileSync(ADMIN_HTML_PATH, 'utf8'), sessionToken);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'",
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && (url === '/help' || url === '/help.html')) {
        const html = injectSessionToken(fs.readFileSync(HELP_HTML_PATH, 'utf8'), sessionToken);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'",
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && url === '/api/state') {
        sendJson(res, 200, await buildState());
        return;
      }

      if (method === 'POST' && url === '/api/config') {
        const body = await readJsonBody(req);
        if (body.language === 'zh' || body.language === 'en') {
          engine.config.language = body.language;
          await engine.adapter.setLanguage?.(body.language).catch(() => {});
        }
        if (typeof body.provider === 'string' && VALID_PROVIDERS.has(body.provider as ModelProviderKind)) {
          engine.config.provider = body.provider as ModelProviderKind;
        }
        if (typeof body.apiBaseUrl === 'string') engine.config.apiBaseUrl = body.apiBaseUrl;
        if (typeof body.geminiApiKey === 'string' && body.geminiApiKey.trim()) {
          const trimmedKey = body.geminiApiKey.trim();
          if (engine.config.provider === 'anthropic' || trimmedKey.startsWith('sk-ant-')) {
            engine.config.anthropicApiKey = trimmedKey;
          } else if (engine.config.provider === 'openai_compat') {
            engine.config.openaiCompatApiKey = trimmedKey;
          } else {
            engine.config.geminiApiKey = trimmedKey;
          }
        }
        if (typeof body.anthropicApiKey === 'string' && body.anthropicApiKey.trim()) {
          engine.config.anthropicApiKey = body.anthropicApiKey.trim();
        }
        if (typeof body.openaiCompatApiKey === 'string' && body.openaiCompatApiKey.trim()) {
          engine.config.openaiCompatApiKey = body.openaiCompatApiKey.trim();
        }
        if (typeof body.l1Model === 'string' && body.l1Model.trim()) engine.config.l1Model = body.l1Model.trim();
        if (typeof body.l2Model === 'string' && body.l2Model.trim()) engine.config.l2Model = body.l2Model.trim();
        if (body.liveProtocol === 'gemini_live' || body.liveProtocol === 'openai_realtime') {
          engine.config.liveProtocol = body.liveProtocol;
        }
        if (typeof body.virtualCursorEnabled === 'boolean') {
          engine.config.virtualCursorEnabled = body.virtualCursorEnabled;
        }
        if (typeof body.screenMemoryEnabled === 'boolean') {
          engine.config.screenMemoryEnabled = body.screenMemoryEnabled;
        }
        if (typeof body.offlinePrivateMode === 'boolean') {
          engine.config.offlinePrivateMode = body.offlinePrivateMode;
        }
        if (typeof body.dailyBudgetUsd === 'number' && body.dailyBudgetUsd > 0) {
          engine.config.dailyBudgetUsd = body.dailyBudgetUsd;
          engine.costTracker.setDailyBudget(body.dailyBudgetUsd);
        }
        if (body.privacyMode === 'hybrid' || body.privacyMode === 'ax_only') {
          engine.config.privacyMode = body.privacyMode;
        }
        if (engine.config.offlinePrivateMode) {
          engine.config.privacyMode = 'ax_only';
          engine.config.screenMemoryEnabled = false;
        }
        if (typeof body.livePrivateApp === 'string') {
          engine.config.livePrivateApp = body.livePrivateApp.trim();
        }
        if (typeof body.highRiskConfirm === 'boolean') engine.config.highRiskConfirm = body.highRiskConfirm;
        if (typeof body.safetyDecider === 'string' && VALID_DECIDERS.has(body.safetyDecider as SafetyDeciderMode)) {
          engine.config.safetyDecider = body.safetyDecider as SafetyDeciderMode;
        }
        if (typeof body.safetyDeciderBaseUrl === 'string' && body.safetyDeciderBaseUrl.trim()) {
          engine.config.safetyDeciderBaseUrl = body.safetyDeciderBaseUrl.trim();
        }
        if (typeof body.safetyDeciderModel === 'string' && body.safetyDeciderModel.trim()) {
          engine.config.safetyDeciderModel = body.safetyDeciderModel.trim();
        }
        if (typeof body.appNotesEnabled === 'boolean') engine.config.appNotesEnabled = body.appNotesEnabled;
        if (typeof body.addBundleId === 'string' && body.addBundleId.trim()) {
          const bid = body.addBundleId.trim();
          if (!engine.config.appBlacklist.includes(bid)) engine.config.appBlacklist.push(bid);
        }
        if (typeof body.removeBundleId === 'string' && body.removeBundleId.trim()) {
          engine.config.appBlacklist = engine.config.appBlacklist.filter((id) => id !== body.removeBundleId);
        }
        saveConfig(engine.config);
        await engine.adapter.setBlacklist(engine.config.appBlacklist).catch(() => {});
        sendJson(res, 200, await buildState());
        return;
      }

      if (method === 'POST' && url === '/api/voice/toggle') {
        const body = await readJsonBody(req);
        const enabled = Boolean(body.enabled);
        if (opts.onToggleVoice) {
          const result = await opts.onToggleVoice(enabled);
          sendJson(res, 200, result);
        } else {
          sendJson(res, 200, { ok: false, voiceActive: false, detail: 'Voice bridge not attached.' });
        }
        return;
      }

      if (method === 'POST' && url === '/api/voice/dictate') {
        const body = await readJsonBody(req);
        if (!engine.adapter.listenOnce) {
          sendJson(res, 200, {
            ok: false,
            transcript: '',
            onDevice: false,
            detail: `Offline on-device speech dictation is not supported on ${getPlatformDisplayName()}.`,
          });
          return;
        }
        const timeoutSec = typeof body.timeoutSec === 'number' ? body.timeoutSec : 7;
        const speech = await engine.adapter.listenOnce({
          timeoutSec,
          language: engine.config.language ?? 'zh',
        });
        if (speech.ok && speech.transcript && body.autoRun) {
          const mode =
            body.mode === 'act' || body.mode === 'background' || body.mode === 'guide'
              ? body.mode
              : 'dry-run';
          const runResult = await engine.executeGoalLoop(speech.transcript, { mode });
          sendJson(res, 200, { ...speech, runResult });
          return;
        }
        sendJson(res, 200, speech);
        return;
      }

      if (method === 'POST' && url === '/api/test-provider') {
        const result = await engine.provider.testConnection();
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url === '/api/notes') {
        const body = await readJsonBody(req);
        try {
          engine.appNotes.addNote(String(body.appKey ?? ''), String(body.note ?? ''));
          sendJson(res, 200, { appNotes: engine.appNotes.listAll() });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (method === 'DELETE' && url === '/api/notes') {
        const body = await readJsonBody(req);
        engine.appNotes.removeApp(String(body.appKey ?? ''));
        sendJson(res, 200, { appNotes: engine.appNotes.listAll() });
        return;
      }

      if (method === 'POST' && url === '/api/run') {
        const body = await readJsonBody(req);
        const goal = String(body.goal ?? '').trim();
        const mode =
          body.mode === 'act' || body.mode === 'background' || body.mode === 'guide'
            ? body.mode
            : 'dry-run';
        const result = await engine.executeGoalLoop(goal, { mode });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && url.startsWith('/api/memory')) {
        const parsed = new URL(url, 'http://127.0.0.1');
        const sinceRaw = parsed.searchParams.get('sinceMinutes');
        const limitRaw = parsed.searchParams.get('limit');
        const keyword = parsed.searchParams.get('q') ?? parsed.searchParams.get('keyword') ?? undefined;
        const appName = parsed.searchParams.get('app') ?? undefined;
        const entries = engine.screenMemory.query({
          sinceMinutes: sinceRaw ? Number(sinceRaw) : undefined,
          limit: limitRaw ? Number(limitRaw) : 20,
          keyword,
          appName,
        });
        sendJson(res, 200, { total: engine.screenMemory.count(), entries });
        return;
      }

      if (method === 'POST' && url === '/api/memory/clear') {
        engine.screenMemory.clear();
        sendJson(res, 200, { ok: true, total: 0 });
        return;
      }

      if (method === 'POST' && url === '/api/traces/clear') {
        engine.traces.clear();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && url === '/api/skills/replay') {
        const body = await readJsonBody(req);
        const params =
          body.params && typeof body.params === 'object'
            ? (body.params as Record<string, string>)
            : {};
        const mode =
          body.mode === 'dry-run' || body.mode === 'guide' || body.mode === 'background'
            ? body.mode
            : 'act';
        const resReplay = await engine.replaySkill(String(body.idOrName ?? ''), params, { mode });
        if (!resReplay.found) {
          sendJson(res, 404, { error: resReplay.summary });
          return;
        }
        sendJson(res, resReplay.status === 'missing_param' ? 400 : 200, resReplay);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    sessionToken,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
