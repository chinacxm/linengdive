import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { startAdminServer, type AdminServerHandle } from './admin-server.ts';
import { loadConfig, saveConfig } from './config.ts';
import { LinengDiveEngine } from './engine.ts';
import { GeminiLiveSession } from './live-session.ts';
import { OpenAIRealtimeSession } from './openai-realtime-session.ts';
import {
  createPlatformAdapter,
  getPlatformDisplayName,
  type PlatformDaemonAdapter,
} from './platform-adapter.ts';
import type { LinengDiveConfig } from './types.ts';

const execFileAsync = promisify(execFile);

function openBrowserUrl(url: string): void {
  try {
    if (process.platform === 'darwin') {
      void execFileAsync('open', [url]).catch(() => {});
    } else if (process.platform === 'win32') {
      void execFileAsync('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }).catch(() => {});
    } else {
      void execFileAsync('xdg-open', [url]).catch(() => {});
    }
  } catch {
    // ignore headless environments
  }
}

export interface HUDGoalEvent {
  goal?: string;
  mode?: 'dry-run' | 'act' | 'background' | 'guide' | 'antigravity';
}

/**
 * Checks whether the current frontmost desktop context matches an optional Live Private Mode filter
 * (matches either `appName` or `bundleId`, case-insensitively).
 */
export function isLivePrivateAppAllowed(
  ctx: { appName?: string; bundleId?: string } | null | undefined,
  livePrivateApp?: string,
): boolean {
  const filter = (livePrivateApp ?? '').trim().toLowerCase();
  if (!filter) return true;
  if (!ctx) return false;
  const app = (ctx.appName ?? '').trim().toLowerCase();
  const bid = (ctx.bundleId ?? '').trim().toLowerCase();
  return app === filter || bid === filter || app.includes(filter) || bid.includes(filter);
}

export interface DaemonController {
  handleGoalSubmitted(event: HUDGoalEvent): Promise<void>;
  handleEmergencyStop(reason: string): void;
  toggleLiveVoice(enabled: boolean): Promise<{ ok: boolean; voiceActive: boolean; detail: string }>;
  start(): Promise<void>;
  stop(): void;
}

/**
 * Bridges the native Swift Floating HUD events <-> Fast Brain engine <-> Antigravity agentapi.
 */
export function createDaemonController(
  engine: LinengDiveEngine,
  ipc: PlatformDaemonAdapter,
  opts: {
    onAgentHandoff?: (prompt: string) => Promise<{ ok: boolean; detail: string }>;
  } = {},
): DaemonController {
  let active = true;
  let runningGoal = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let liveVideoTimer: NodeJS.Timeout | null = null;
  let liveSession: GeminiLiveSession | OpenAIRealtimeSession | null = null;
  let liveCaptionBuffer = '';

  const handoffToAntigravity = opts.onAgentHandoff ?? defaultAgentApiHandoff;

  function stopLiveVideoLoop(): void {
    if (liveVideoTimer) {
      clearInterval(liveVideoTimer);
      liveVideoTimer = null;
    }
  }

  async function toggleLiveVoice(enabled: boolean): Promise<{ ok: boolean; voiceActive: boolean; detail: string }> {
    if (!enabled) {
      stopLiveVideoLoop();
      liveSession?.close();
      liveSession = null;
      await ipc.stopAudio?.().catch(() => {});
      await ipc.updateHUD('idle', 'Live 语音已关闭').catch(() => {});
      return { ok: true, voiceActive: false, detail: 'Live voice stopped.' };
    }
    if (engine.config.offlinePrivateMode) {
      return {
        ok: false,
        voiceActive: false,
        detail: '离线隐私模式（offlinePrivateMode）已开启，已禁止云端全双工实时语音外发。请使用端侧离线听写。',
      };
    }
    if (!ipc.startAudio) {
      return {
        ok: false,
        voiceActive: false,
        detail: `当前平台 (${getPlatformDisplayName()}) 暂不支持原生全双工语音管道（仅 macOS Swift 伴生层支持）。`,
      };
    }
    const protocol = engine.config.liveProtocol === 'openai_realtime' ? 'openai_realtime' : 'gemini_live';
    const hasKey =
      protocol === 'openai_realtime'
        ? Boolean((engine.config.openaiCompatApiKey || process.env.OPENAI_API_KEY || '').trim())
        : Boolean(engine.config.geminiApiKey);
    if (!hasKey) {
      stopLiveVideoLoop();
      await ipc.stopAudio?.().catch(() => {});
      return {
        ok: false,
        voiceActive: false,
        detail:
          protocol === 'openai_realtime'
            ? 'OpenAI Realtime 语音需要配置 OPENAI_API_KEY（或后台 OpenAI-compatible API Key）。'
            : 'Live 全双工语音需要配置 GEMINI_API_KEY（可在后台配置并存入系统凭据库）。',
      };
    }
    try {
      stopLiveVideoLoop();
      liveCaptionBuffer = '';
      liveSession?.close();
      const handlers = {
        onAudioOutput: (b64: string) => {
          void ipc.playAudio24k?.(b64).catch(() => {});
        },
        onTextOutput: (chunk: string) => {
          liveCaptionBuffer = `${liveCaptionBuffer}${chunk}`.slice(-220);
          void ipc
            .drawOverlay({
              kind: 'caption',
              captionText: liveCaptionBuffer.trim(),
              captionSubtext: protocol === 'openai_realtime' ? 'LIVE · OPENAI REALTIME' : 'LIVE · GEMINI LIVE',
              durationMs: 6000,
            })
            .catch(() => {});
        },
        onInterrupted: () => {
          liveCaptionBuffer = '';
          void ipc.interruptAudio?.().catch(() => {});
        },
        onToolCall: async (call: { id: string; name: string; args: Record<string, unknown> }) => {
          const privateTarget = engine.config.livePrivateApp?.trim();
          if (privateTarget) {
            const activeCtx = await ipc.getContext().catch(() => null);
            if (!isLivePrivateAppAllowed(activeCtx, privateTarget)) {
              return {
                status: 'blocked',
                summary: `Live Private Mode locked to "${privateTarget}"; active app "${activeCtx?.appName ?? 'unknown'}" skipped.`,
              };
            }
          }
          if (call.name === 'desktop_annotate_guide') {
            const res = await engine.executeGoalLoop(String(call.args.target ?? call.args.label ?? ''), { mode: 'guide' });
            return { status: res.status, summary: res.summary };
          }
          if (call.name === 'escalate_to_antigravity') {
            return handoffToAntigravity(String(call.args.prompt ?? ''));
          }
          const res = await engine.executeGoalLoop(String(call.args.goal ?? ''), { mode: 'act' });
          return { status: res.status, summary: res.summary };
        },
        onStateChange: (st: 'connecting' | 'connected' | 'reconnecting' | 'closed') => {
          if (st === 'connected') {
            const label = protocol === 'openai_realtime' ? 'OpenAI Realtime 已连接' : 'Gemini Live 已连接';
            void ipc.updateHUD('listening', `${label} · 随时开口说话`).catch(() => {});
          } else if (st === 'closed') {
            stopLiveVideoLoop();
          }
        },
        onReconnectStatus: (info: { attempt: number; maxAttempts: number; exhausted: boolean; message: string }) => {
          void ipc.updateHUD(info.exhausted ? 'stopped' : 'listening', info.message).catch(() => {});
          void ipc
            .drawOverlay({
              kind: 'caption',
              captionText: info.message,
              captionSubtext: info.exhausted ? 'LIVE · DISCONNECTED' : `LIVE · RECONNECT ${info.attempt}/${info.maxAttempts}`,
              durationMs: 6000,
            })
            .catch(() => {});
        },
      };
      liveSession =
        protocol === 'openai_realtime'
          ? new OpenAIRealtimeSession(engine.config, handlers)
          : new GeminiLiveSession(engine.config, handlers);
      liveSession.connect();
      await ipc.startAudio();
      // Stream screen context at up to 1 FPS (frame-diff gated inside liveSession, skipped in ax_only mode).
      // When livePrivateApp is configured, only capture activeWindowOnly when that exact app is frontmost.
      liveVideoTimer = setInterval(() => {
        if (!liveSession || engine.config.privacyMode === 'ax_only') return;
        const privateTarget = engine.config.livePrivateApp?.trim();
        if (privateTarget) {
          void ipc
            .getContext()
            .then((ctx) => {
              if (!isLivePrivateAppAllowed(ctx, privateTarget)) return null;
              return ipc.captureFrame({ maxDimension: 768, activeWindowOnly: true });
            })
            .then((frame) => {
              if (frame) liveSession?.sendVideoFrame(frame.jpegBase64, frame.frameHash);
            })
            .catch(() => {});
          return;
        }
        void ipc
          .captureFrame({ maxDimension: 768, activeWindowOnly: false })
          .then((frame) => {
            liveSession?.sendVideoFrame(frame.jpegBase64, frame.frameHash);
          })
          .catch(() => {});
      }, 1050);
      return { ok: true, voiceActive: true, detail: 'Live voice + 1 FPS screen stream started (16kHz in / 24kHz out).' };
    } catch (err) {
      stopLiveVideoLoop();
      liveSession?.close();
      liveSession = null;
      return { ok: false, voiceActive: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async function defaultAgentApiHandoff(prompt: string): Promise<{ ok: boolean; detail: string }> {
    try {
      const { stdout } = await execFileAsync('agentapi', ['new-conversation', prompt], { timeout: 10000 });
      return { ok: true, detail: stdout.trim() || 'Started Antigravity conversation.' };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function handleEmergencyStop(reason: string): void {
    engine.abort(reason);
    liveSession?.sendInterrupt();
    void ipc.interruptAudio?.().catch(() => {});
    runningGoal = false;
    console.log(`[linengdive-daemon] emergency_stop: ${reason}`);
  }

  async function handleGoalSubmitted(event: HUDGoalEvent): Promise<void> {
    const goal = (event.goal ?? '').trim();
    const mode = event.mode ?? 'act';
    if (!goal) return;

    if (runningGoal) {
      await ipc.updateHUD('thinking', '上一任务仍在执行，按双击 Esc 或 Stop 可中止');
      return;
    }

    runningGoal = true;
    try {
      if (mode === 'antigravity') {
        await ipc.updateHUD('thinking', `转交 Antigravity: ${goal}`);
        const handed = await handoffToAntigravity(goal);
        await ipc.updateHUD(
          handed.ok ? 'completed' : 'error',
          handed.ok ? '已唤醒 Antigravity 对话执行' : `转交失败: ${handed.detail}`,
          engine.costTracker.getSummary().totalEstimatedUsd,
        );
        return;
      }

      await ipc.updateHUD('thinking', `执行中: ${goal}`, engine.costTracker.getSummary().totalEstimatedUsd);
      const result = await engine.executeGoalLoop(goal, { mode });

      if (result.status === 'escalate_antigravity') {
        if (mode === 'dry-run' || mode === 'guide') {
          await ipc.updateHUD(
            'idle',
            `[${mode === 'dry-run' ? '演练' : '指导'}] 检测到工程任务，拟转交 Antigravity（未实际调用外部工具）`,
            result.estimatedUsd,
          );
          return;
        }
        await ipc.updateHUD('thinking', '检测到工程任务，转交 Antigravity…');
        const handed = await handoffToAntigravity(goal);
        await ipc.updateHUD(
          handed.ok ? 'idle' : 'error',
          handed.ok ? '已转交 Antigravity 原生工具执行' : `转交失败: ${handed.detail}`,
          result.estimatedUsd,
        );
        return;
      }

      const hudState =
        result.status === 'completed'
          ? 'idle'
          : result.status === 'needs_confirmation'
            ? 'confirming'
            : 'stopped';
      await ipc.updateHUD(
        hudState,
        `[${result.status}] ${result.summary}`,
        result.estimatedUsd,
      );
    } finally {
      runningGoal = false;
    }
  }

  async function ensureConnected(): Promise<void> {
    if (!active) return;
    const ok = await ipc.ping();
    if (ok) {
      console.log(`[linengdive-daemon] connected to native daemon at ${engine.config.socketPath}`);
      await ipc.setBlacklist(engine.config.appBlacklist).catch(() => {});
      await ipc.updateHUD('idle', 'linengdive 快脑已连接 (Ctrl+Space)').catch(() => {});
      return;
    }
    reconnectTimer = setTimeout(() => {
      void ensureConnected();
    }, 1500);
  }

  return {
    handleGoalSubmitted,
    handleEmergencyStop,
    toggleLiveVoice,
    async start(): Promise<void> {
      ipc.on('hud.goal_submitted', (params: HUDGoalEvent) => {
        void handleGoalSubmitted(params ?? {});
      });
      ipc.on('hud.voice_toggled', (params: { enabled?: boolean }) => {
        void toggleLiveVoice(Boolean(params?.enabled));
      });
      ipc.on('audio.speech_chunk', (params: { pcm16kBase64?: string }) => {
        if (params?.pcm16kBase64 && liveSession) {
          liveSession.sendAudioChunk(params.pcm16kBase64);
        }
      });
      ipc.on('safety.emergency_stop', (params: { reason?: string }) => {
        handleEmergencyStop(params?.reason ?? 'native_kill_switch');
      });
      ipc.on('app.language_changed', (params: { language?: string }) => {
        if (params?.language === 'zh' || params?.language === 'en') {
          engine.config.language = params.language;
          saveConfig(engine.config);
        }
      });
      await ensureConnected();
    },
    stop(): void {
      active = false;
      stopLiveVideoLoop();
      liveSession?.close();
      liveSession = null;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      engine.provider.closeSessions();
      ipc.close();
    },
  };
}

// Run standalone when executed directly (handles spaces in paths via pathToFileURL)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config: LinengDiveConfig = loadConfig();
  const adapter = createPlatformAdapter(config);
  const engine = new LinengDiveEngine(config, adapter);
  const controller = createDaemonController(engine, adapter);
  const shouldOpenBrowser = process.argv.includes('--open');
  let adminHandle: AdminServerHandle | null = null;

  const shutdown = () => {
    controller.stop();
    void adminHandle?.close().finally(() => process.exit(0));
    if (!adminHandle) process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`[linengdive-daemon] starting on ${getPlatformDisplayName()} (socket=${config.socketPath})`);
  void startAdminServer(engine, config.adminPort, {
    onToggleVoice: (enabled) => controller.toggleLiveVoice(enabled),
  })
    .then((handle) => {
      adminHandle = handle;
      console.log(`[linengdive-admin] console ready at ${handle.url}`);
      if (shouldOpenBrowser) {
        openBrowserUrl(handle.url);
      }
    })
    .catch((err) => {
      console.error(`[linengdive-admin] failed to start:`, err instanceof Error ? err.message : err);
    });
  void controller.start();
}
