import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAdminServer } from '../src/admin-server.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { LinengDiveEngine } from '../src/engine.ts';
import { matchInstantCommand } from '../src/instant.ts';
import { LinuxNativeAdapter, WindowsNativeAdapter } from '../src/platform-adapter.ts';
import { toWindowsSendKeys } from '../src/adapters/windows-adapter.ts';
import type { LinuxCapabilities } from '../src/adapters/linux-adapter.ts';
import { formatReplayTable, loadReplaySummary } from '../src/replay.ts';
import {
  buildElementTable,
  formatElementTableForPrompt,
  resolveElementFromTable,
} from '../src/router.ts';
import type {
  BackgroundActionParams,
  DesktopContext,
  LinengDiveConfig,
  NativeAdapter,
} from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function makeTempConfig(overrides: Partial<LinengDiveConfig> = {}): LinengDiveConfig {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-v06-'));
  return {
    ...DEFAULT_CONFIG,
    provider: 'demo',
    dataDir,
    highRiskConfirm: true,
    safetyDecider: 'off',
    ...overrides,
  };
}

function makeSampleContext(): DesktopContext {
  return {
    appName: 'System Settings',
    bundleId: 'com.apple.systempreferences',
    pid: 1001,
    windowTitle: 'Appearance',
    windowFrame: { x: 0, y: 0, width: 1200, height: 800 },
    displayWidth: 1440,
    displayHeight: 900,
    extractDurationMs: 1.2,
    nodeCount: 3,
    axNodes: [
      {
        id: 'ax_1',
        role: 'AXButton',
        title: 'Light',
        enabled: true,
        focused: false,
        frame: { x: 40, y: 180, width: 80, height: 40 },
        children: [],
      },
      {
        id: 'ax_2',
        role: 'AXButton',
        title: 'Dark Mode',
        enabled: true,
        focused: false,
        frame: { x: 100, y: 195, width: 80, height: 40 },
        children: [],
      },
      {
        id: 'ax_3',
        role: 'AXTextField',
        title: 'Search Settings',
        enabled: true,
        focused: false,
        frame: { x: 300, y: 60, width: 200, height: 30 },
        children: [],
      },
    ],
  };
}

function makeMockAdapter(
  ctx: DesktopContext,
  hooks: {
    onClick?: (x: number, y: number) => void;
    onBg?: (p: BackgroundActionParams) => boolean;
    onHotkey?: (keys: string[]) => void;
    onOpenApp?: (name: string) => boolean;
    onScroll?: (dy: number, dx: number) => void;
    speechTranscript?: string;
  } = {},
): NativeAdapter {
  return {
    async ping() {
      return true;
    },
    async getPermissions() {
      return { accessibility: true, screenRecording: true, microphone: true };
    },
    async getContext() {
      return ctx;
    },
    async captureFrame() {
      return {
        jpegBase64: Buffer.from('fake-jpeg').toString('base64'),
        width: 1200,
        height: 800,
        sourceRect: { x: 0, y: 0, width: 1200, height: 800 },
        byteSize: 9,
        frameHash: 'deadbeefcafebabe',
        excludedBundleIds: [],
      };
    },
    async setBlacklist() {},
    async click(x, y) {
      hooks.onClick?.(x, y);
    },
    async typeText() {},
    async scroll(dy, dx = 0) {
      hooks.onScroll?.(dy, dx);
    },
    async pressHotkey(keys) {
      hooks.onHotkey?.(keys);
    },
    async openApp(appName) {
      return hooks.onOpenApp ? hooks.onOpenApp(appName) : true;
    },
    async performBackgroundAction(params) {
      return hooks.onBg ? hooks.onBg(params) : true;
    },
    async listenOnce() {
      return {
        ok: Boolean(hooks.speechTranscript),
        transcript: hooks.speechTranscript ?? '',
        onDevice: true,
        detail: hooks.speechTranscript ? 'Completed (on-device)' : 'No speech',
      };
    },
    async drawOverlay() {},
    async updateHUD() {},
    async resetAbort() {},
  };
}

test('matchInstantCommand handles bilingual scroll, tab/history hotkeys, and safe openApp while rejecting unsafe goals', () => {
  const down = matchInstantCommand('向下滚动', 'darwin');
  assert.equal(down?.type, 'scroll');
  assert.equal(down?.deltaY, -240);

  const up = matchInstantCommand('scroll up', 'win32');
  assert.equal(up?.type, 'scroll');
  assert.equal(up?.deltaY, 240);

  const newTabMac = matchInstantCommand('新建标签页', 'darwin');
  assert.equal(newTabMac?.type, 'hotkey');
  assert.deepEqual(newTabMac?.keys, ['cmd', 't']);

  const newTabWin = matchInstantCommand('new tab', 'win32');
  assert.deepEqual(newTabWin?.keys, ['ctrl', 't']);

  const backLin = matchInstantCommand('后退', 'linux');
  assert.deepEqual(backLin?.keys, ['alt', 'left']);

  const openSafari = matchInstantCommand('open Safari', 'darwin');
  assert.equal(openSafari?.type, 'open_app');
  assert.equal(openSafari?.appName, 'Safari');

  const openZh = matchInstantCommand('打开 日历', 'darwin');
  assert.equal(openZh?.type, 'open_app');
  assert.equal(openZh?.appName, '日历');

  // Compound, path, URL, flag, and shell-metacharacter goals must NOT take the instant shortcut
  assert.equal(matchInstantCommand('open Safari and search weather', 'darwin'), null);
  assert.equal(matchInstantCommand('打开 浏览器 然后搜索新闻', 'darwin'), null);
  assert.equal(matchInstantCommand('open https://example.com', 'darwin'), null);
  assert.equal(matchInstantCommand('open -a Terminal', 'darwin'), null);
  assert.equal(matchInstantCommand('open Calculator; whoami', 'darwin'), null);
});

test('LinengDiveEngine executes Instant Fast-Path commands with zero LLM calls and logs StepPhaseTimings', async () => {
  const cfg = makeTempConfig({ provider: 'gemini', geminiApiKey: '' }); // No LLM configured at all!
  const hotkeys: string[][] = [];
  const scrolls: Array<[number, number]> = [];
  const opened: string[] = [];

  const adapter = makeMockAdapter(makeSampleContext(), {
    onHotkey: (k) => hotkeys.push(k),
    onScroll: (dy, dx) => scrolls.push([dy, dx]),
    onOpenApp: (app) => {
      opened.push(app);
      return true;
    },
  });
  const engine = new LinengDiveEngine(cfg, adapter);

  const r1 = await engine.executeGoal('下一个标签页', { mode: 'act' });
  assert.equal(r1.status, 'completed');
  assert.equal(r1.usedInstantFastPath, true);
  assert.equal(r1.estimatedUsd, 0);
  assert.deepEqual(hotkeys, [['ctrl', 'tab']]);
  assert.ok(r1.timings && r1.timings.observeMs >= 0 && r1.timings.actMs >= 0);

  const r2 = await engine.executeGoalLoop('scroll down', { mode: 'act', settleDelayMs: 0 });
  assert.equal(r2.status, 'completed');
  assert.equal(r2.totalSteps, 1);
  assert.deepEqual(scrolls, [[-240, 0]]);

  const r3 = await engine.executeGoal('打开 备忘录', { mode: 'background' });
  assert.equal(r3.status, 'completed');
  assert.deepEqual(opened, ['备忘录']);
});

test('#1..#N Element Table and Set-of-Marks index grounding deterministically snap hallucinated coordinates', async () => {
  const ctx = makeSampleContext();
  const table = buildElementTable(ctx.axNodes);
  assert.equal(table.length, 3);
  assert.equal(table[1].index, 2);
  assert.equal(table[1].title, 'Dark Mode');
  assert.equal(table[1].cx, 140);
  assert.equal(table[1].cy, 215);

  const promptBlock = formatElementTableForPrompt(table);
  assert.match(promptBlock, /#2 \[AXButton\] "Dark Mode" @\(140,215\) id=ax_2/);

  assert.equal(resolveElementFromTable(table, { targetIndex: 2 })?.id, 'ax_2');
  assert.equal(resolveElementFromTable(table, { targetNodeId: '#3' })?.id, 'ax_3');
  assert.equal(resolveElementFromTable(table, { targetNodeId: 'ax_1' })?.index, 1);

  const clicked: Array<[number, number]> = [];
  const cfg = makeTempConfig({ provider: 'demo' });
  const engine = new LinengDiveEngine(cfg, makeMockAdapter(ctx, { onClick: (x, y) => clicked.push([x, y]) }));

  // Simulate an LLM returning targetIndex: 2 with wildly wrong coordinates (999, 999)
  engine.provider.planFromAX = async () => ({
    inputTokens: 50,
    outputTokens: 20,
    modelUsed: 'mock-l1',
    action: {
      type: 'click',
      tier: 'L1_AX_SEMANTIC',
      targetIndex: 2,
      x: 999,
      y: 999,
      intent: 'Enable night theme via #2',
      confidence: 0.95,
    },
  });

  const res = await engine.executeGoal('Switch to night theme', { mode: 'act' });
  assert.equal(res.status, 'completed');
  // Must snap to #2 center (140, 215), NOT (999, 999)!
  assert.deepEqual(clicked, [[140, 215]]);
});

test('Background mode invokes OS accessibility actions with zero physical mouse clicks and fails closed on raw pixels', async () => {
  const ctx = makeSampleContext();
  let physicalClicks = 0;
  const bgCalls: BackgroundActionParams[] = [];
  let allowBg = true;

  const cfg = makeTempConfig({ provider: 'demo' });
  const engine = new LinengDiveEngine(
    cfg,
    makeMockAdapter(ctx, {
      onClick: () => {
        physicalClicks += 1;
      },
      onBg: (params) => {
        bgCalls.push(params);
        return allowBg;
      },
    }),
  );

  // 1. Exact AX node in background mode -> invokes performBackgroundAction, 0 physical clicks!
  const okRes = await engine.executeGoal('Dark Mode', { mode: 'background' });
  assert.equal(okRes.status, 'completed');
  assert.equal(physicalClicks, 0);
  assert.equal(bgCalls.length, 1);
  assert.equal(bgCalls[0].nodeId, 'ax_2');
  assert.equal(bgCalls[0].actionKind, 'click');

  // 2. Adapter reports element has no AXPress / InvokePattern -> fail-closed blocked, 0 physical clicks!
  allowBg = false;
  const blockedRes = await engine.executeGoal('Dark Mode', { mode: 'background' });
  assert.equal(blockedRes.status, 'blocked');
  assert.match(blockedRes.summary, /Background mode requires an actionable accessibility element/);
  assert.equal(physicalClicks, 0);
});

test('WindowsNativeAdapter and LinuxNativeAdapter support background actions, hotkeys, and offline speech', async () => {
  assert.equal(toWindowsSendKeys(['ctrl', 'tab']), '^{TAB}');
  assert.equal(toWindowsSendKeys(['ctrl', 'shift', 'tab']), '^+{TAB}');
  assert.equal(toWindowsSendKeys(['alt', 'left']), '%{LEFT}');
  assert.equal(toWindowsSendKeys(['cmd', 't']), '^t');

  let lastWinEnv: Record<string, string> | undefined;
  const winAdapter = new WindowsNativeAdapter({ appBlacklist: [], language: 'en' }, async (script, opts) => {
    lastWinEnv = opts?.env;
    if (script.includes('InvokePattern')) return 'BG_OK';
    if (script.includes('SendKeys')) return '';
    if (script.includes('Start-Process')) return 'APP_OK';
    if (script.includes('SpeechRecognitionEngine')) {
      return JSON.stringify({ ok: true, transcript: 'Dark Mode', onDevice: true, detail: 'Completed (System.Speech)' });
    }
    return 'OK';
  });

  const winBg = await winAdapter.performBackgroundAction({ nodeId: 'uia_1', title: 'Save', actionKind: 'click' });
  assert.equal(winBg, true);
  assert.equal(lastWinEnv?.LD_BG_ID, 'uia_1');

  await winAdapter.pressHotkey(['ctrl', 'shift', 'tab']);
  assert.equal(lastWinEnv?.LD_SENDKEYS, '^+{TAB}');

  assert.equal(await winAdapter.openApp('Calculator'), true);
  assert.equal(await winAdapter.openApp('calc.exe; whoami'), false);

  const speech = await winAdapter.listenOnce({ timeoutSec: 5, language: 'en' });
  assert.equal(speech.ok, true);
  assert.equal(speech.transcript, 'Dark Mode');
  assert.equal(speech.onDevice, true);

  // Linux X11 & Wayland background + hotkey checks
  const linuxCmds: Array<{ bin: string; args: string[]; input?: string }> = [];
  const caps: LinuxCapabilities = {
    sessionType: 'wayland',
    xdotool: null,
    ydotool: '/usr/bin/ydotool',
    wtype: '/usr/bin/wtype',
    xprop: null,
    grim: '/usr/bin/grim',
    scrot: null,
    maim: null,
    importBin: null,
    gnomeScreenshot: null,
    zenity: '/usr/bin/zenity',
    kdialog: null,
    notifySend: null,
    wlCopy: '/usr/bin/wl-copy',
    xclip: null,
    python3: '/usr/bin/python3',
    secretTool: null,
    audioRecord: null,
    gtkLaunch: '/usr/bin/gtk-launch',
  };
  const linAdapter = new LinuxNativeAdapter(
    { appBlacklist: [], language: 'zh' },
    {
      caps,
      runner: async (bin, args, opts) => {
        linuxCmds.push({ bin, args, input: opts?.input });
        if (bin.endsWith('python3')) return { stdout: 'BG_OK', stderr: '' };
        return { stdout: '', stderr: '' };
      },
    },
  );

  const linBg = await linAdapter.performBackgroundAction({ nodeId: 'atspi_2', actionKind: 'type', text: 'hello' });
  assert.equal(linBg, true);
  assert.ok(linuxCmds[0].input?.includes('"atspi_2"'));

  await linAdapter.pressHotkey(['ctrl', 'tab']);
  assert.deepEqual(linuxCmds[1].args, ['-M', 'ctrl', '-k', 'Tab', '-m', 'ctrl']);
});

test('SafetyDecider escalates subtle semantic risks via local Ollama API but never downgrades SafetyGuard blocks', async () => {
  let mockDecision = 'ask';
  const ollamaServer = http.createServer(async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                decision: mockDecision,
                reason: 'Drops production database schema',
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => ollamaServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (ollamaServer.address() as { port: number }).port;

  try {
    const ctx = makeSampleContext();
    ctx.axNodes.push({
      id: 'ax_9',
      role: 'AXButton',
      title: 'Truncate Production Schema',
      enabled: true,
      focused: false,
      frame: { x: 400, y: 400, width: 140, height: 36 },
      children: [],
    });

    const cfg = makeTempConfig({
      safetyDecider: 'ollama',
      safetyDeciderBaseUrl: `http://127.0.0.1:${port}/v1`,
      safetyDeciderModel: 'qwen2.5:3b',
    });
    // Adapter WITHOUT requestConfirm so 'ask' returns status='needs_confirmation'
    const adapter = makeMockAdapter(ctx);
    const engine = new LinengDiveEngine(cfg, adapter);

    // 1. Phrase without explicit regex keyword ("Truncate Production Schema") gets escalated by AI SafetyDecider
    const escalated = await engine.executeGoal('Truncate Production Schema', { mode: 'act' });
    assert.equal(escalated.status, 'needs_confirmation');
    assert.equal(escalated.safety?.matchedRule, 'ai_decider_ollama');
    assert.match(escalated.summary, /\[AI Decider\] Drops production database schema/);

    // 2. Even if AI returns "allow", deterministic SafetyGuard "Delete Account" MUST NOT be downgraded!
    mockDecision = 'allow';
    ctx.axNodes.push({
      id: 'ax_10',
      role: 'AXButton',
      title: 'Delete Account',
      enabled: true,
      focused: false,
      frame: { x: 400, y: 450, width: 140, height: 36 },
      children: [],
    });
    const stillGuarded = await engine.executeGoal('Delete Account', { mode: 'act' });
    assert.equal(stillGuarded.status, 'needs_confirmation');
  } finally {
    await new Promise<void>((resolve) => ollamaServer.close(() => resolve()));
  }
});

test('Replay summary, waterfall table formatter, CLI replay command, and AdminServer offline dictation work end-to-end', async () => {
  const cfg = makeTempConfig();
  let bgInvoked = 0;
  const adapter = makeMockAdapter(makeSampleContext(), {
    speechTranscript: 'Dark Mode',
    onBg: () => {
      bgInvoked += 1;
      return true;
    },
  });
  const engine = new LinengDiveEngine(cfg, adapter);

  await engine.executeGoal('Dark Mode', { mode: 'background' });
  await engine.executeGoal('向下滚动', { mode: 'act' });

  const summary = loadReplaySummary(cfg.dataDir, { limit: 10 });
  assert.equal(summary.totalTraces, 2);
  assert.equal(summary.okCount, 2);
  const table = formatReplayTable(summary);
  assert.match(table, /Mode\/Tier/);
  assert.match(table, /background\/L1_AX/);
  assert.match(table, /p50=/);

  // Verify `node scripts/cli.mjs replay` CLI
  const cliJson = JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'cli.mjs'), 'replay', '--data-dir', cfg.dataDir, '--json'],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(cliJson.totalTraces, 2);

  // Verify AdminServer `/api/voice/dictate` + `safetyDecider` persistence
  const admin = await startAdminServer(engine, 0, { sessionToken: 'v06_test_token' });
  try {
    const stateResp = await fetch(`${admin.url}/api/state`).then((r) => r.json());
    assert.equal(stateResp.offlineSpeechSupported, true);
    assert.equal(stateResp.config.safetyDecider, 'off');

    const updated = await fetch(`${admin.url}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Linengdive-Token': 'v06_test_token',
      },
      body: JSON.stringify({ safetyDecider: 'ollama', safetyDeciderModel: 'qwen2.5:3b' }),
    }).then((r) => r.json());
    assert.equal(updated.config.safetyDecider, 'ollama');

    const dictateResp = await fetch(`${admin.url}/api/voice/dictate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Linengdive-Token': 'v06_test_token',
      },
      body: JSON.stringify({ timeoutSec: 5, autoRun: true, mode: 'background' }),
    }).then((r) => r.json());

    assert.equal(dictateResp.ok, true);
    assert.equal(dictateResp.onDevice, true);
    assert.equal(dictateResp.transcript, 'Dark Mode');
    assert.equal(dictateResp.runResult.status, 'completed');
    assert.equal(bgInvoked, 2);
  } finally {
    await admin.close();
  }
});
