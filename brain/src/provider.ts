import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AXNode,
  CaptureFrame,
  CLIAccountStatus,
  DesktopAction,
  LinengDiveConfig,
  ModelProviderKind,
} from './types.ts';
import { GeminiClient, type ModelPlanResult } from './gemini-client.ts';
import { PersistentCLISession } from './persistent-cli.ts';
import { buildElementTable, flattenAXNodes, formatElementTableForPrompt } from './router.ts';

export const DEFAULT_CLAUDE_L1_MODEL = 'claude-haiku-4-5';
export const DEFAULT_CLAUDE_L2_MODEL = 'claude-sonnet-4-6';
export const ANTHROPIC_API_VERSION = '2023-06-01';

export function resolveClaudeModel(configured: string | undefined, fallback: string): string {
  const trimmed = configured?.trim();
  if (!trimmed) return fallback;
  if (/^(claude-|haiku$|sonnet$|opus$)/i.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

function runProcessClosedStdin(
  binary: string,
  args: string[],
  opts: { timeoutMs: number; env: NodeJS.ProcessEnv; cwd: string },
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const isWinCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary);
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env,
      cwd: opts.cwd,
      shell: isWinCmdShim,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        reject(new Error(`CLI timed out after ${opts.timeoutMs}ms`));
      }
    }, opts.timeoutMs);

    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.once('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.once('close', (status) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ status, stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
  });
}

const CLI_PROVIDERS: Array<{
  id: CLIAccountStatus['id'];
  label: string;
  binary: string;
  acpBinary?: string;
  builtInAcp?: boolean;
  streamingCapable?: boolean;
}> = [
  { id: 'codex_cli', label: 'ChatGPT / Codex 会员 (codex CLI)', binary: 'codex', acpBinary: 'codex-acp' },
  { id: 'gemini_cli', label: 'Google Gemini 会员 (gemini CLI)', binary: 'gemini', builtInAcp: true },
  { id: 'agy_cli', label: 'Antigravity 会员 (agy CLI)', binary: 'agy', streamingCapable: true },
  {
    id: 'claude_cli',
    label: 'Claude 会员 (claude CLI)',
    binary: 'claude',
    acpBinary: 'claude-agent-acp',
    streamingCapable: true,
  },
];

export function isSubscriptionProvider(kind: ModelProviderKind): boolean {
  return kind === 'codex_cli' || kind === 'gemini_cli' || kind === 'agy_cli' || kind === 'claude_cli';
}

export function resolveBinaryPath(binary: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const home = os.homedir();
  const isWin = platform === 'win32';
  const dirs = isWin
    ? [
        ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : []),
        ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs')] : []),
        path.join(home, '.local', 'bin'),
        ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
      ]
    : [
        path.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
      ];
  const exts = isWin && !/\.(exe|cmd|bat|ps1)$/i.test(binary) ? ['.exe', '.cmd', '.bat', ''] : [''];
  const accessFlag = isWin ? fs.constants.F_OK : fs.constants.X_OK;
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const ext of exts) {
      const full = path.join(dir, `${binary}${ext}`);
      try {
        fs.accessSync(full, accessFlag);
        return full;
      } catch {
        // keep searching
      }
    }
  }
  return undefined;
}

export function detectInstalledCLIs(): CLIAccountStatus[] {
  return CLI_PROVIDERS.map((item) => {
    const found = resolveBinaryPath(item.binary);
    const acpSupported = Boolean(
      (item.builtInAcp && found) || (item.acpBinary && resolveBinaryPath(item.acpBinary)),
    );
    return {
      id: item.id,
      label: item.label,
      binary: item.binary,
      installed: Boolean(found),
      path: found,
      streamingSupported: Boolean(found && item.streamingCapable),
      acpSupported,
    };
  });
}

function extractFirstJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error(`Model did not return valid JSON: ${cleaned.slice(0, 180)}`);
  }
}

/**
 * Multi-provider model planner supporting:
 * - Subscription CLI modes (zero extra API cost, uses user's own logged-in official CLI;
 *   persistent streaming NDJSON for `agy_cli` and `claude_cli` to avoid cold-start latency):
 *   'codex_cli' (ChatGPT/Codex), 'gemini_cli' (Gemini), 'agy_cli' (Antigravity), 'claude_cli' (Claude)
 * - BYOK Native API Key modes:
 *   'anthropic' (Native Anthropic Messages API: Claude Haiku 4.5 / Sonnet 4.6 / Opus 4.6),
 *   'gemini' (Google AI Studio),
 *   'openai_compat' (OpenAI / OpenRouter / DeepSeek / Ollama)
 * - Zero-key offline mode: 'demo'
 */
export class UnifiedModelProvider {
  private readonly config: LinengDiveConfig;
  private readonly gemini: GeminiClient;
  private readonly persistentSessions = new Map<string, PersistentCLISession>();

  constructor(config: LinengDiveConfig) {
    this.config = config;
    this.gemini = new GeminiClient(config);
  }

  closeSessions(): void {
    for (const session of this.persistentSessions.values()) {
      session.close();
    }
    this.persistentSessions.clear();
  }

  private resolveAnthropicApiKey(): string {
    const legacyFallback =
      this.config.geminiApiKey?.trim().startsWith('sk-ant-') ? this.config.geminiApiKey.trim() : '';
    return (
      this.config.anthropicApiKey?.trim() ||
      process.env.ANTHROPIC_API_KEY?.trim() ||
      legacyFallback ||
      ''
    );
  }

  private resolveOpenAICompatApiKey(): string {
    const legacyFallback =
      this.config.geminiApiKey && !this.config.geminiApiKey.trim().startsWith('sk-ant-')
        ? this.config.geminiApiKey.trim()
        : '';
    return (
      this.config.openaiCompatApiKey?.trim() ||
      process.env.OPENAI_API_KEY?.trim() ||
      legacyFallback ||
      ''
    );
  }

  isConfigured(): boolean {
    if (this.config.provider === 'demo') return true;
    if (isSubscriptionProvider(this.config.provider)) {
      const entry = CLI_PROVIDERS.find((c) => c.id === this.config.provider);
      return Boolean(entry && resolveBinaryPath(entry.binary));
    }
    if (this.config.provider === 'anthropic') {
      return Boolean(this.resolveAnthropicApiKey());
    }
    if (this.config.provider === 'openai_compat') {
      if (this.config.apiBaseUrl?.includes('127.0.0.1') || this.config.apiBaseUrl?.includes('localhost')) {
        return true;
      }
      return Boolean(this.resolveOpenAICompatApiKey());
    }
    return this.gemini.hasApiKey();
  }

  async testConnection(): Promise<{ ok: boolean; detail: string }> {
    if (this.config.provider === 'demo') {
      return { ok: true, detail: 'Demo 离线演练模式就绪（无需网络与 Key）。' };
    }
    if (isSubscriptionProvider(this.config.provider)) {
      const entry = CLI_PROVIDERS.find((c) => c.id === this.config.provider)!;
      const bin = resolveBinaryPath(entry.binary);
      if (!bin) {
        return { ok: false, detail: `未在本机找到 ${entry.binary} CLI，请先安装并登录。` };
      }
      try {
        const text = await this.invokeSubscriptionCLI(
          this.config.provider,
          'Reply with ONLY this JSON: {"ok":true}',
          35000,
        );
        return { ok: true, detail: `${entry.label} 连通成功 (${bin}) · 返回: ${text.slice(0, 80)}` };
      } catch (err) {
        return { ok: false, detail: `${entry.label} 调用失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (this.config.provider === 'anthropic') {
      const apiKey = this.resolveAnthropicApiKey();
      if (!apiKey) {
        return { ok: false, detail: 'Anthropic Claude API 未配置 API Key（请填写 sk-ant-... 或设置 ANTHROPIC_API_KEY）。' };
      }
      const baseUrl = (this.config.apiBaseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
      const model = resolveClaudeModel(this.config.l1Model, DEFAULT_CLAUDE_L1_MODEL);
      try {
        const resp = await fetch(`${baseUrl}/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': ANTHROPIC_API_VERSION,
          },
          body: JSON.stringify({
            model,
            max_tokens: 32,
            messages: [{ role: 'user', content: 'Reply with ONLY: {"ok":true}' }],
          }),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          return { ok: false, detail: `Anthropic API HTTP ${resp.status}: ${errText.slice(0, 180)}` };
        }
        const data = (await resp.json()) as { content?: Array<{ type?: string; text?: string }> };
        const text = (data.content ?? [])
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('');
        return { ok: true, detail: `Anthropic Claude API 连通成功 (${model}) · 返回: ${text.slice(0, 80)}` };
      } catch (err) {
        return { ok: false, detail: `Anthropic API 连接失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (!this.isConfigured()) {
      return { ok: false, detail: '当前 API Key 模式未配置密钥。' };
    }
    return { ok: true, detail: `Provider (${this.config.provider}) 配置已就绪。` };
  }

  async planFromAX(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[] = [],
    stepHistory: string[] = [],
  ): Promise<ModelPlanResult> {
    if (this.config.provider === 'demo') {
      return this.planDemo(goal, nodes, 'L1_AX_SEMANTIC');
    }
    const goalWithHistory = stepHistory.length
      ? `${goal}\n[Already completed steps: ${stepHistory.join(' -> ')}. If the overall goal is now satisfied, return {"type":"done","intent":"Goal complete","confidence":0.95}.]`
      : goal;
    if (isSubscriptionProvider(this.config.provider)) {
      return this.planViaSubscriptionCLI(goalWithHistory, appName, nodes, appNotes);
    }
    if (this.config.provider === 'anthropic') {
      return this.callAnthropicAX(goalWithHistory, appName, nodes, appNotes);
    }
    if (this.config.provider === 'openai_compat') {
      return this.callOpenAICompatAX(goalWithHistory, appName, nodes, appNotes);
    }
    const enrichedGoal = appNotes.length
      ? `${goalWithHistory}\n[Per-app notes for ${appName}: ${appNotes.join(' | ')}]`
      : goalWithHistory;
    return this.gemini.planFromAX(enrichedGoal, appName, nodes);
  }

  async planFromScreenshot(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[] = [],
    stepHistory: string[] = [],
    nodes: AXNode[] = [],
  ): Promise<ModelPlanResult> {
    if (this.config.provider === 'demo') {
      return this.planDemo(goal, nodes, 'L2_VISUAL_CU');
    }
    const goalWithHistory = stepHistory.length
      ? `${goal}\n[Already completed steps: ${stepHistory.join(' -> ')}. If the overall goal is now satisfied, return {"type":"done","intent":"Goal complete","confidence":0.95}.]`
      : goal;
    if (isSubscriptionProvider(this.config.provider)) {
      return this.planVisualViaSubscriptionCLI(goalWithHistory, appName, frame, appNotes, nodes);
    }
    if (this.config.provider === 'anthropic') {
      return this.callAnthropicVisual(goalWithHistory, appName, frame, appNotes, nodes);
    }
    if (this.config.provider === 'openai_compat') {
      return this.callOpenAICompatVisual(goalWithHistory, appName, frame, appNotes, nodes);
    }
    const enrichedGoal = appNotes.length
      ? `${goalWithHistory}\n[Per-app notes for ${appName}: ${appNotes.join(' | ')}]`
      : goalWithHistory;
    return this.gemini.planFromScreenshot(enrichedGoal, appName, frame, nodes);
  }

  private async callAnthropicAX(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const model = resolveClaudeModel(this.config.l1Model, DEFAULT_CLAUDE_L1_MODEL);
    const table = buildElementTable(nodes, 90);
    const prompt = [
      `Active app: ${appName}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      `Return ONLY a single raw JSON object (no markdown fences), preferring targetIndex (#1..#N):`,
      `{"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetNodeId":"ax_x","targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.85}`,
      `Elements:\n${formatElementTableForPrompt(table)}`,
    ]
      .filter(Boolean)
      .join('\n');

    return this.postAnthropicMessages(model, prompt, 'L1_AX_SEMANTIC');
  }

  private async callAnthropicVisual(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[],
    nodes: AXNode[] = [],
  ): Promise<ModelPlanResult> {
    const model = resolveClaudeModel(this.config.l2Model, DEFAULT_CLAUDE_L2_MODEL);
    const table = buildElementTable(nodes, 40);
    const text = [
      `Active app: ${appName}. Screenshot resolution: ${frame.width}x${frame.height}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      table.length ? `Known UI marks (#N):\n${formatElementTableForPrompt(table)}` : '',
      `Return ONLY a single raw JSON object (no markdown fences):`,
      `{"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.85}`,
    ]
      .filter(Boolean)
      .join('\n');

    const content = [
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: frame.jpegBase64,
        },
      },
      { type: 'text', text },
    ];
    return this.postAnthropicMessages(model, content, 'L2_VISUAL_CU');
  }

  private async postAnthropicMessages(
    model: string,
    userContent: string | Array<Record<string, unknown>>,
    tier: 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU',
  ): Promise<ModelPlanResult> {
    const apiKey = this.resolveAnthropicApiKey();
    if (!apiKey) {
      throw new Error('Anthropic API key missing (set ANTHROPIC_API_KEY or configure in Admin Console)');
    }
    const baseUrl = (this.config.apiBaseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
    const resp = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_API_VERSION,
      },
      body: JSON.stringify({
        model,
        max_tokens: 512,
        temperature: 0.1,
        system: 'You are linengdive desktop grounding planner. Output ONLY one raw JSON object with no markdown fences.',
        messages: [{ role: 'user', content: userContent }],
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Anthropic API ${resp.status}: ${errText.slice(0, 300)}`);
    }

    const data = (await resp.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const raw = (data.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n');
    const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
    return {
      action: {
        type: parsed.type ?? 'done',
        tier,
        x: parsed.x,
        y: parsed.y,
        text: parsed.text,
        targetIndex: typeof parsed.targetIndex === 'number' ? parsed.targetIndex : undefined,
        targetNodeId: parsed.targetNodeId,
        targetLabel: parsed.targetLabel,
        intent: parsed.intent ?? `Planned by Anthropic Claude (${model})`,
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.82,
      },
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
      modelUsed: model,
    };
  }

  private async planViaSubscriptionCLI(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const table = buildElementTable(nodes, 80);
    const prompt = [
      `You are linengdive desktop grounding planner. Do NOT run any tools; output ONLY a single raw JSON object.`,
      `Active app: ${appName}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      `Schema: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetNodeId":"ax_x","targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.85}`,
      `Elements:\n${formatElementTableForPrompt(table)}`,
    ]
      .filter(Boolean)
      .join('\n');

    const raw = await this.invokeSubscriptionCLI(this.config.provider, prompt, 35000);
    const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
    return {
      action: {
        type: parsed.type ?? 'done',
        tier: 'L1_AX_SEMANTIC',
        x: parsed.x,
        y: parsed.y,
        text: parsed.text,
        targetIndex: typeof parsed.targetIndex === 'number' ? parsed.targetIndex : undefined,
        targetNodeId: parsed.targetNodeId,
        targetLabel: parsed.targetLabel,
        intent: parsed.intent ?? `Planned via ${this.config.provider}`,
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.8,
      },
      inputTokens: 0,
      outputTokens: 0,
    };
  }

  private async planVisualViaSubscriptionCLI(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[],
    nodes: AXNode[] = [],
  ): Promise<ModelPlanResult> {
    const tmpImg = path.join(os.tmpdir(), `linengdive-frame-${Date.now()}.jpg`);
    fs.writeFileSync(tmpImg, Buffer.from(frame.jpegBase64, 'base64'));
    try {
      const table = buildElementTable(nodes, 35);
      const prompt = [
        `Inspect the screenshot at ${tmpImg} (${frame.width}x${frame.height}) for active app "${appName}".`,
        appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
        `Goal: ${goal}`,
        table.length ? `Known UI marks (#N):\n${formatElementTableForPrompt(table)}` : '',
        `Output ONLY raw JSON: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.8}`,
      ]
        .filter(Boolean)
        .join('\n');

      const raw = await this.invokeSubscriptionCLI(this.config.provider, prompt, 45000, tmpImg);
      const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
      return {
        action: {
          type: parsed.type ?? 'done',
          tier: 'L2_VISUAL_CU',
          x: parsed.x,
          y: parsed.y,
          text: parsed.text,
          targetIndex: typeof parsed.targetIndex === 'number' ? parsed.targetIndex : undefined,
          targetLabel: parsed.targetLabel,
          intent: parsed.intent ?? `Visual planned via ${this.config.provider}`,
          confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.75,
        },
        inputTokens: 0,
        outputTokens: 0,
      };
    } finally {
      fs.rmSync(tmpImg, { force: true });
    }
  }

  private getOrCreatePersistentSession(
    key: string,
    binary: string,
    args: string[],
    env: NodeJS.ProcessEnv,
  ): PersistentCLISession {
    const existing = this.persistentSessions.get(key);
    if (existing) return existing;
    const session = new PersistentCLISession({
      binary,
      args,
      env,
      cwd: os.tmpdir(),
    });
    this.persistentSessions.set(key, session);
    return session;
  }

  private async invokeSubscriptionCLI(
    kind: ModelProviderKind,
    prompt: string,
    timeoutMs: number,
    imagePath?: string,
  ): Promise<string> {
    const home = os.homedir();
    const extraPathDirs =
      process.platform === 'win32'
        ? [
            ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : []),
            path.join(home, '.local', 'bin'),
          ]
        : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    const env = {
      ...process.env,
      GEMINI_CLI_TRUST_WORKSPACE: 'true',
      PATH: [...extraPathDirs, process.env.PATH ?? ''].filter(Boolean).join(path.delimiter),
    };

    // v0.4.0 Persistent streaming NDJSON engine for `agy_cli` and `claude_cli` (eliminates cold-start latency)
    if (!imagePath && (kind === 'agy_cli' || kind === 'claude_cli')) {
      const binary = resolveBinaryPath(kind === 'agy_cli' ? 'agy' : 'claude') || (kind === 'agy_cli' ? 'agy' : 'claude');
      const claudeModel = kind === 'claude_cli' ? resolveClaudeModel(this.config.l1Model, '') : '';
      const streamArgs =
        kind === 'agy_cli'
          ? ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands']
          : [
              '--print',
              '--verbose',
              '--input-format',
              'stream-json',
              '--output-format',
              'stream-json',
              '--no-session-persistence',
              ...(claudeModel ? ['--model', claudeModel] : []),
            ];
      const sessionKey = `${kind}:${claudeModel || 'default'}`;
      try {
        const session = this.getOrCreatePersistentSession(sessionKey, binary, streamArgs, env);
        const streamed = await session.sendTurn(prompt, timeoutMs);
        if (streamed) return streamed;
      } catch {
        // Gracefully tear down broken stream and fall back to one-shot CLI invocation
        this.persistentSessions.get(sessionKey)?.close();
        this.persistentSessions.delete(sessionKey);
      }
    }

    let binary = '';
    let args: string[] = [];
    let codexOutFile: string | null = null;

    if (kind === 'codex_cli') {
      binary = resolveBinaryPath('codex') || 'codex';
      codexOutFile = path.join(os.tmpdir(), `linengdive-codex-out-${Date.now()}.txt`);
      // Skip git repo check, capture last message cleanly via -o, cap reasoning effort for speed
      args = ['exec', '--skip-git-repo-check', '-c', 'model_reasoning_effort=low', '-o', codexOutFile];
      if (imagePath) {
        args.push('-i', imagePath);
      }
      args.push(prompt);
    } else if (kind === 'gemini_cli') {
      binary = resolveBinaryPath('gemini') || 'gemini';
      args = ['--skip-trust', '-p', prompt];
      if (this.config.l1Model && !this.config.l1Model.startsWith('gpt') && !this.config.l1Model.startsWith('claude')) {
        args.unshift('-m', this.config.l1Model);
      }
    } else if (kind === 'agy_cli') {
      binary = resolveBinaryPath('agy') || 'agy';
      args = ['-p', prompt];
    } else if (kind === 'claude_cli') {
      binary = resolveBinaryPath('claude') || 'claude';
      const claudeModel = resolveClaudeModel(imagePath ? this.config.l2Model : this.config.l1Model, '');
      args = ['--no-session-persistence', ...(claudeModel ? ['--model', claudeModel] : []), '-p', prompt];
    } else {
      throw new Error(`Not a subscription CLI provider: ${kind}`);
    }

    try {
      const res = await runProcessClosedStdin(binary, args, {
        timeoutMs,
        env,
        cwd: os.tmpdir(),
      });
      if (codexOutFile && fs.existsSync(codexOutFile)) {
        const captured = fs.readFileSync(codexOutFile, 'utf8').trim();
        if (captured) return captured;
      }
      if (res.stdout) return res.stdout;
      if (res.stderr && res.stderr.includes('{')) return res.stderr;
      if (res.status !== 0) {
        throw new Error(`CLI exited with code ${res.status}: ${(res.stderr || res.stdout).slice(0, 200)}`);
      }
      return res.stdout;
    } finally {
      if (codexOutFile) fs.rmSync(codexOutFile, { force: true });
    }
  }

  private planDemo(
    goal: string,
    nodes: AXNode[],
    tier: 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU',
  ): ModelPlanResult {
    const flat = flattenAXNodes(nodes, 20);
    const first = flat[0];
    const action: DesktopAction = {
      type: goal.toLowerCase().includes('scroll') ? 'scroll' : 'annotate',
      tier,
      targetNodeId: first?.id,
      targetLabel: first?.title || 'Demo Target',
      x: first ? first.frame.x + first.frame.width / 2 : 640,
      y: first ? first.frame.y + first.frame.height / 2 : 360,
      rect: first?.frame ?? { x: 540, y: 320, width: 200, height: 48 },
      deltaY: -160,
      intent: `[Demo] Planned for "${goal}"`,
      confidence: 0.99,
    };
    return { action, inputTokens: 0, outputTokens: 0 };
  }

  private async callOpenAICompatAX(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const baseUrl = (this.config.apiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const table = buildElementTable(nodes, 90);
    const prompt = [
      `Active app: ${appName}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      `Return JSON only: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetNodeId":"ax_x","targetLabel":"...","x":0,"y":0,"text":"...","intent":"...","confidence":0.8}`,
      `Elements:\n${formatElementTableForPrompt(table)}`,
    ]
      .filter(Boolean)
      .join('\n');

    return this.postChatCompletions(baseUrl, this.config.l1Model, [{ role: 'user', content: prompt }], 'L1_AX_SEMANTIC');
  }

  private async callOpenAICompatVisual(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[],
    nodes: AXNode[] = [],
  ): Promise<ModelPlanResult> {
    const baseUrl = (this.config.apiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const table = buildElementTable(nodes, 40);
    const text = [
      `Active app: ${appName}. Screen: ${frame.width}x${frame.height}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      table.length ? `Known UI marks (#N):\n${formatElementTableForPrompt(table)}` : '',
      `Return JSON only: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetLabel":"...","x":0,"y":0,"text":"...","intent":"...","confidence":0.8}`,
    ]
      .filter(Boolean)
      .join('\n');

    return this.postChatCompletions(
      baseUrl,
      this.config.l2Model,
      [
        {
          role: 'user',
          content: [
            { type: 'text', text },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frame.jpegBase64}` } },
          ],
        },
      ],
      'L2_VISUAL_CU',
    );
  }

  private async postChatCompletions(
    baseUrl: string,
    model: string,
    messages: Array<Record<string, unknown>>,
    tier: 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU',
  ): Promise<ModelPlanResult> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const compatKey = this.resolveOpenAICompatApiKey();
    if (compatKey) {
      headers.Authorization = `Bearer ${compatKey}`;
    }
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`OpenAI-compat API ${resp.status}: ${errText.slice(0, 300)}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const raw = data.choices?.[0]?.message?.content ?? '{}';
    const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
    return {
      action: {
        type: parsed.type ?? 'done',
        tier,
        x: parsed.x,
        y: parsed.y,
        text: parsed.text,
        targetIndex: typeof parsed.targetIndex === 'number' ? parsed.targetIndex : undefined,
        targetNodeId: parsed.targetNodeId,
        targetLabel: parsed.targetLabel,
        intent: parsed.intent ?? 'Planned by OpenAI-compat provider',
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.75,
      },
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      modelUsed: model,
    };
  }
}
