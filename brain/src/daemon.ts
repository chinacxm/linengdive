import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { startAdminServer, type AdminServerHandle } from './admin-server.ts';
import { loadConfig, saveConfig } from './config.ts';
import { GravityDiveEngine } from './engine.ts';
import { UnixIPCClient } from './ipc-client.ts';
import type { GravityDiveConfig } from './types.ts';

const execFileAsync = promisify(execFile);

export interface HUDGoalEvent {
  goal?: string;
  mode?: 'dry-run' | 'act' | 'guide' | 'antigravity';
}

export interface DaemonController {
  handleGoalSubmitted(event: HUDGoalEvent): Promise<void>;
  handleEmergencyStop(reason: string): void;
  start(): Promise<void>;
  stop(): void;
}

/**
 * Bridges the native Swift Floating HUD events <-> Fast Brain engine <-> Antigravity agentapi.
 */
export function createDaemonController(
  engine: GravityDiveEngine,
  ipc: UnixIPCClient,
  opts: {
    onAgentHandoff?: (prompt: string) => Promise<{ ok: boolean; detail: string }>;
  } = {},
): DaemonController {
  let active = true;
  let runningGoal = false;
  let reconnectTimer: NodeJS.Timeout | null = null;

  const handoffToAntigravity = opts.onAgentHandoff ?? defaultAgentApiHandoff;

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
    runningGoal = false;
    console.log(`[gravity-dive-daemon] emergency_stop: ${reason}`);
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
      console.log(`[gravity-dive-daemon] connected to native daemon at ${engine.config.socketPath}`);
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
    async start(): Promise<void> {
      ipc.on('hud.goal_submitted', (params: HUDGoalEvent) => {
        void handleGoalSubmitted(params ?? {});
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
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      ipc.close();
    },
  };
}

// Run standalone when executed directly (handles spaces in paths via pathToFileURL)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config: GravityDiveConfig = loadConfig();
  const ipc = new UnixIPCClient(config.socketPath);
  const engine = new GravityDiveEngine(config, ipc);
  const controller = createDaemonController(engine, ipc);
  let adminHandle: AdminServerHandle | null = null;

  const shutdown = () => {
    controller.stop();
    void adminHandle?.close().finally(() => process.exit(0));
    if (!adminHandle) process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`[gravity-dive-daemon] starting (socket=${config.socketPath})`);
  void startAdminServer(engine, config.adminPort)
    .then((handle) => {
      adminHandle = handle;
      console.log(`[gravity-dive-admin] console ready at ${handle.url}`);
    })
    .catch((err) => {
      console.error(`[gravity-dive-admin] failed to start:`, err instanceof Error ? err.message : err);
    });
  void controller.start();
}
