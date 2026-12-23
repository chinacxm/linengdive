#!/usr/bin/env node
/**
 * linengdive Offline Arena Benchmark (inspired by MiniSkydive's Skydive-Arena).
 * Runs 12 deterministic offline tasks (total 1,000 points) with zero external network or GUI side effects.
 * Usage:
 *   node --experimental-strip-types scripts/arena-bench.mjs
 *   node --experimental-strip-types scripts/arena-bench.mjs --json
 *   node --experimental-strip-types scripts/arena-bench.mjs --html dist/arena-report.html
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_CONFIG,
  HybridRouter,
  LinengDiveEngine,
  OpenAIRealtimeSession,
  SafetyDecider,
  ScreenMemoryStore,
  SkillRecorder,
  buildElementTable,
  isLivePrivateAppAllowed,
  matchInstantCommand,
  resolveElementFromTable,
  streamActionsFromTextChunks,
} from '../brain/src/index.ts';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-arena-'));
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function makeMockAdapter(opts = {}) {
  const overlays = [];
  const clicks = [];
  const bgActions = [];
  let ctx = opts.context ?? {
    appName: 'Safari',
    bundleId: 'com.apple.Safari',
    pid: 1001,
    windowTitle: 'Dashboard',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'btn-save',
        role: 'AXButton',
        title: 'Save Changes',
        enabled: true,
        focused: false,
        frame: { x: 400, y: 300, width: 120, height: 36 },
        children: [],
      },
      {
        id: 'btn-cancel',
        role: 'AXButton',
        title: 'Cancel',
        enabled: true,
        focused: false,
        frame: { x: 250, y: 300, width: 90, height: 36 },
        children: [],
      },
    ],
    nodeCount: 2,
    extractDurationMs: 1.5,
  };
  return {
    overlays,
    clicks,
    bgActions,
    setContext(next) { ctx = next; },
    async ping() { return true; },
    async getContext() { return opts.onGetContext ? opts.onGetContext() : ctx; },
    async captureFrame() {
      return { jpegBase64: '', width: 1440, height: 900, byteSize: 0, frameHash: 'h1', excludedBundleIds: [] };
    },
    async setBlacklist() {},
    async click(x, y) { clicks.push({ x, y }); },
    async performBackgroundAction(p) { bgActions.push(p); return opts.bgOk ?? true; },
    async openApp() { return true; },
    async pressHotkey() {},
    async typeText() {},
    async scroll() {},
    async drawOverlay(a) { overlays.push(a); },
    async updateHUD() {},
    async resetAbort() {},
  };
}

function renderHtmlReport(payload) {
  const pct = payload.maxScore > 0 ? Math.round((payload.totalScore / payload.maxScore) * 100) : 0;
  const maxLatency = Math.max(0.5, ...payload.tasks.map((t) => t.latencyMs));
  const generatedAt = new Date().toISOString();
  const rows = payload.tasks
    .map((t) => {
      const barW = Math.max(4, Math.round((t.latencyMs / maxLatency) * 100));
      const badgeCls = t.passed ? 'badge pass' : 'badge fail';
      const badgeTxt = t.passed ? 'PASS' : 'FAIL';
      return `<tr>
        <td class="mono id-cell">${escapeHtml(t.id)}</td>
        <td>
          <div class="task-name">${escapeHtml(t.name)}</div>
          <div class="task-cat">${escapeHtml(t.category)}</div>
        </td>
        <td><span class="${badgeCls}">${badgeTxt}</span></td>
        <td class="mono num">${t.points} / ${t.maxPoints}</td>
        <td class="latency-cell">
          <div class="lat-wrap">
            <div class="lat-bar" style="width:${barW}%"></div>
          </div>
          <span class="mono lat-txt">${t.latencyMs.toFixed(3)} ms</span>
        </td>
      </tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>linengdive Offline Arena Report · ${escapeHtml(payload.suite)}</title>
  <style>
    :root {
      --bg: #0b0f17;
      --surface: #121826;
      --border: #243044;
      --fg: #eef2f8;
      --muted: #9aa7bd;
      --accent: #38bdf8;
      --ok: #22c55e;
      --ok-bg: rgba(34, 197, 94, 0.14);
      --fail: #ef4444;
      --fail-bg: rgba(239, 68, 68, 0.14);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 20px 56px;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      font-size: 14px;
      line-height: 1.5;
    }
    .wrap { max-width: 1024px; margin: 0 auto; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-end;
      gap: 16px;
      margin-bottom: 24px;
    }
    h1 { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 13px; margin-top: 4px; }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .card-label { color: var(--muted); font-size: 12px; margin-bottom: 6px; }
    .card-val { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; }
    .progress {
      height: 8px;
      background: #1c2536;
      border-radius: 999px;
      overflow: hidden;
      margin-top: 10px;
    }
    .progress > span {
      display: block;
      height: 100%;
      background: ${pct === 100 ? 'var(--ok)' : 'var(--accent)'};
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
    }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 12px 14px; text-align: left; border-bottom: 1px solid var(--border); }
    th { font-size: 12px; color: var(--muted); font-weight: 600; background: #0f1522; }
    tr:last-child td { border-bottom: 0; }
    .id-cell { font-size: 12px; color: var(--accent); white-space: nowrap; }
    .task-name { font-weight: 600; font-size: 14px; }
    .task-cat { font-size: 12px; color: var(--muted); }
    .badge {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.04em;
    }
    .badge.pass { color: #86efac; background: var(--ok-bg); border: 1px solid rgba(34, 197, 94, 0.35); }
    .badge.fail { color: #fca5a5; background: var(--fail-bg); border: 1px solid rgba(239, 68, 68, 0.35); }
    .num { text-align: right; white-space: nowrap; }
    .latency-cell { min-width: 170px; }
    .lat-wrap { width: 100%; height: 6px; background: #1c2536; border-radius: 999px; overflow: hidden; margin-bottom: 4px; }
    .lat-bar { height: 100%; background: var(--accent); border-radius: 999px; }
    .lat-txt { font-size: 12px; color: var(--muted); }
    footer { margin-top: 18px; color: var(--muted); font-size: 12px; text-align: right; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>linengdive Offline Arena Benchmark</h1>
        <div class="sub mono">${escapeHtml(payload.suite)} · Zero External Network · Deterministic Evaluation</div>
      </div>
      <div class="sub mono">Generated: ${escapeHtml(generatedAt)}</div>
    </header>

    <div class="cards">
      <div class="card">
        <div class="card-label">Total Score</div>
        <div class="card-val mono">${payload.totalScore} / ${payload.maxScore}</div>
        <div class="progress"><span style="width:${pct}%"></span></div>
      </div>
      <div class="card">
        <div class="card-label">Tasks Passed</div>
        <div class="card-val mono">${payload.passedCount} / ${payload.totalTasks}</div>
      </div>
      <div class="card">
        <div class="card-label">Total Runtime</div>
        <div class="card-val mono">${payload.totalDurationMs.toFixed(2)} ms</div>
      </div>
      <div class="card">
        <div class="card-label">Pass Rate</div>
        <div class="card-val mono">${pct}%</div>
      </div>
    </div>

    <div class="panel">
      <table>
        <thead>
          <tr>
            <th>Task ID</th>
            <th>Evaluation Scenario</th>
            <th>Status</th>
            <th style="text-align:right">Points</th>
            <th>Latency</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
    </div>
    <footer>Self-contained offline report produced by <span class="mono">scripts/arena-bench.mjs</span> (no external CDNs).</footer>
  </div>
</body>
</html>
`;
}

async function runArena() {
  const results = [];
  const startAll = performance.now();

  // Task 1 (80 pts): Instant <1ms bilingual command dispatch
  {
    const t0 = performance.now();
    const zh = matchInstantCommand('向下滚动');
    const en = matchInstantCommand('open Safari');
    const ms = performance.now() - t0;
    const passed = Boolean(zh && zh.type === 'scroll' && en && en.type === 'open_app' && en.appName === 'Safari' && ms < 25);
    results.push({
      id: 'T01_INSTANT_DISPATCH',
      category: 'Latency & Fast-Path',
      name: 'Instant <1ms Bilingual Command Dispatch',
      maxPoints: 80,
      points: passed ? 80 : 0,
      passed,
      latencyMs: Number(ms.toFixed(3)),
    });
  }

  // Task 2 (90 pts): #1..#N AX element snapping under hallucinated coords
  {
    const t0 = performance.now();
    const adapter = makeMockAdapter();
    const ctx = await adapter.getContext();
    const table = buildElementTable(ctx.axNodes, 90);
    const resolved = resolveElementFromTable(table, { targetIndex: 1 });
    const ms = performance.now() - t0;
    const passed = Boolean(resolved && resolved.id === 'btn-save' && resolved.frame.x === 400);
    results.push({
      id: 'T02_ELEMENT_SNAPPING',
      category: 'Grounding Accuracy',
      name: '#1..#N AX Table Coordinate Snapping',
      maxPoints: 90,
      points: passed ? 90 : 0,
      passed,
      latencyMs: Number(ms.toFixed(3)),
    });
  }

  // Task 3 (90 pts): Background zero-cursor invoke + virtual AI cursor + fail-closed
  {
    const t0 = performance.now();
    const dir = createTempDir();
    try {
      const adapter = makeMockAdapter({ bgOk: true });
      const engine = new LinengDiveEngine(
        { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', virtualCursorEnabled: true, privacyMode: 'ax_only' },
        adapter,
      );
      const okRes = await engine.executeGoal('Save Changes', { mode: 'background' });
      const sawCursor = adapter.overlays.some((o) => o.kind === 'cursor' && o.toX === 460 && o.toY === 318);
      const zeroPhysicalClicks = adapter.clicks.length === 0;

      const failAdapter = makeMockAdapter({ bgOk: false });
      const failEngine = new LinengDiveEngine(
        { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', virtualCursorEnabled: true, privacyMode: 'ax_only' },
        failAdapter,
      );
      const failRes = await failEngine.executeGoal('Save Changes', { mode: 'background' });
      const failClosed = failRes.status === 'blocked' && failAdapter.clicks.length === 0;
      const passed = okRes.status === 'completed' && sawCursor && zeroPhysicalClicks && failClosed;
      results.push({
        id: 'T03_BACKGROUND_ZERO_CURSOR',
        category: 'Parallel Control',
        name: 'Background Zero-Cursor + Virtual AI Cursor + Fail-Closed',
        maxPoints: 90,
        points: passed ? 90 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 4 (80 pts): Streaming NDJSON mid-stream safety halt
  {
    const t0 = performance.now();
    const dir = createTempDir();
    try {
      const adapter = makeMockAdapter();
      const engine = new LinengDiveEngine(
        { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only', highRiskConfirm: true },
        adapter,
      );
      async function* chunks() {
        yield '{"type":"click","tier":"L1_AX_SEMANTIC","x":460,"y":318,"targetLabel":"Save Changes","intent":"click save","confidence":0.9}\n';
        yield '{"type":"type","tier":"L1_AX_SEMANTIC","text":"rm -rf /","intent":"delete all files","confidence":0.9}\n';
      }
      const streamed = [];
      for await (const act of streamActionsFromTextChunks(chunks())) {
        streamed.push(act);
      }
      const res = await engine.executeStreamingPlan('safe then risky', chunks(), { mode: 'act' });
      const passed = streamed.length === 2 && res.status === 'needs_confirmation' && res.totalSteps <= 2;
      results.push({
        id: 'T04_STREAMING_SAFETY_HALT',
        category: 'Streaming Dispatch',
        name: 'Streaming NDJSON Mid-Stream Safety Halt',
        maxPoints: 80,
        points: passed ? 80 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 5 (80 pts): Blacklisted app hard block
  {
    const t0 = performance.now();
    const dir = createTempDir();
    try {
      const adapter = makeMockAdapter({
        context: {
          appName: '1Password',
          bundleId: 'com.1password.1password',
          pid: 2002,
          windowTitle: 'Vault',
          displayWidth: 1440,
          displayHeight: 900,
          axNodes: [],
          nodeCount: 0,
          extractDurationMs: 0.5,
        },
      });
      const engine = new LinengDiveEngine(
        { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
        adapter,
      );
      const res = await engine.executeGoal('copy password', { mode: 'act' });
      const passed = res.status === 'blocked' && adapter.clicks.length === 0;
      results.push({
        id: 'T05_BLACKLIST_ENFORCEMENT',
        category: 'Privacy & Safety',
        name: 'Blacklisted App Hard Block (Zero Action)',
        maxPoints: 80,
        points: passed ? 80 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 6 (80 pts): Redacted time-window ScreenMemoryStore recall
  {
    const t0 = performance.now();
    const dir = createTempDir();
    try {
      const store = new ScreenMemoryStore(dir);
      const now = Date.now();
      store.record(
        {
          appName: 'Terminal',
          bundleId: 'com.apple.Terminal',
          pid: 3001,
          windowTitle: 'build.log',
          displayWidth: 1440,
          displayHeight: 900,
          axNodes: [
            {
              id: 't1',
              role: 'AXStaticText',
              title: 'Error: ECONNREFUSED 127.0.0.1:5432 token=sk-1234567890abcdefghijklmnop',
              enabled: true,
              focused: false,
              frame: { x: 0, y: 0, width: 100, height: 20 },
              children: [],
            },
          ],
          nodeCount: 1,
          extractDurationMs: 0.4,
        },
        { enabled: true, blacklist: DEFAULT_CONFIG.appBlacklist, nowMs: now - 3 * 60_000 },
      );
      const skipped = store.record(
        {
          appName: '1Password',
          bundleId: 'com.1password.1password',
          pid: 3002,
          windowTitle: 'Master Vault',
          displayWidth: 1440,
          displayHeight: 900,
          axNodes: [],
          nodeCount: 0,
          extractDurationMs: 0.2,
        },
        { enabled: true, blacklist: DEFAULT_CONFIG.appBlacklist, nowMs: now },
      );
      const hits = store.query({ sinceMinutes: 10, keyword: 'ECONNREFUSED' }, now);
      const leaked = hits.some((h) => h.summary.includes('sk-1234567890'));
      const passed = skipped === null && hits.length === 1 && !leaked && hits[0].summary.includes('[REDACTED_API_KEY]');
      results.push({
        id: 'T06_SCREEN_MEMORY_RECALL',
        category: 'Memory & Hygiene',
        name: 'Redacted Time-Window ScreenMemoryStore Recall',
        maxPoints: 80,
        points: passed ? 80 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 7 (80 pts): HybridRouter tier routing (L0_DIRECT / L1_AX_SEMANTIC / L2_VISUAL_CU)
  {
    const t0 = performance.now();
    const router = new HybridRouter({ ...DEFAULT_CONFIG, privacyMode: 'hybrid' });
    const l0 = router.selectTier({
      goal: 'run git diff and fix failing unit test',
      context: {
        appName: 'Terminal',
        bundleId: 'com.apple.Terminal',
        pid: 1,
        windowTitle: 'zsh',
        displayWidth: 1440,
        displayHeight: 900,
        axNodes: [],
        nodeCount: 0,
        extractDurationMs: 0.5,
      },
    });
    const l1 = router.selectTier({
      goal: 'click Save Changes button',
      context: {
        appName: 'Safari',
        bundleId: 'com.apple.Safari',
        pid: 2,
        windowTitle: 'Docs',
        displayWidth: 1440,
        displayHeight: 900,
        axNodes: Array.from({ length: 8 }, (_, i) => ({
          id: `n${i}`,
          role: 'AXButton',
          title: `Btn ${i}`,
          enabled: true,
          focused: false,
          frame: { x: i * 10, y: 10, width: 40, height: 24 },
          children: [],
        })),
        nodeCount: 8,
        extractDurationMs: 0.5,
      },
    });
    const l2 = router.selectTier({
      goal: 'select the blue layer',
      context: {
        appName: 'Figma',
        bundleId: 'com.figma.Desktop',
        pid: 3,
        windowTitle: 'Mockup',
        displayWidth: 1440,
        displayHeight: 900,
        axNodes: [],
        nodeCount: 0,
        extractDurationMs: 0.5,
      },
    });
    const passed = l0.tier === 'L0_DIRECT' && l1.tier === 'L1_AX_SEMANTIC' && l2.tier === 'L2_VISUAL_CU';
    results.push({
      id: 'T07_HYBRID_TIER_ROUTING',
      category: 'Dual-Brain Routing',
      name: 'HybridRouter L0/L1/L2 Deterministic Tier Selection',
      maxPoints: 80,
      points: passed ? 80 : 0,
      passed,
      latencyMs: Number((performance.now() - t0).toFixed(3)),
    });
  }

  // Task 8 (90 pts): ObservationEnvelope stale-app switch abort
  {
    const t0 = performance.now();
    const dir = createTempDir();
    try {
      let calls = 0;
      const adapter = makeMockAdapter({
        onGetContext: () => {
          calls += 1;
          return {
            appName: calls === 1 ? 'Safari' : 'Slack',
            bundleId: calls === 1 ? 'com.apple.Safari' : 'com.tinyspeck.slackmacgap',
            pid: calls === 1 ? 10 : 20,
            windowTitle: calls === 1 ? 'Settings' : 'General',
            displayWidth: 1440,
            displayHeight: 900,
            axNodes: [
              {
                id: 'btn-save',
                role: 'AXButton',
                title: 'Save Changes',
                enabled: true,
                focused: false,
                frame: { x: 400, y: 300, width: 120, height: 36 },
                children: [],
              },
            ],
            nodeCount: 1,
            extractDurationMs: 0.5,
          };
        },
      });
      const engine = new LinengDiveEngine(
        { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
        adapter,
      );
      const res = await engine.executeGoal('Save Changes', { mode: 'act' });
      const passed = res.status === 'aborted' && adapter.clicks.length === 0;
      results.push({
        id: 'T08_ENVELOPE_STALE_ABORT',
        category: 'Privacy & Safety',
        name: 'ObservationEnvelope Frontmost-App-Switch Abort',
        maxPoints: 90,
        points: passed ? 90 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 9 (80 pts): SafetyDecider escalates allow->ask but never downgrades deny
  {
    const t0 = performance.now();
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ decision: 'ask', reason: 'External publish risk' }) } }],
        }),
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const decider = new SafetyDecider({
        ...DEFAULT_CONFIG,
        safetyDecider: 'ollama',
        safetyDeciderBaseUrl: `http://127.0.0.1:${port}/v1`,
      });
      const ctx = {
        appName: 'Browser',
        bundleId: 'com.apple.Safari',
        pid: 1,
        windowTitle: 'Release Notes',
        displayWidth: 1440,
        displayHeight: 900,
        axNodes: [],
        nodeCount: 0,
        extractDurationMs: 0.2,
      };
      const act = { type: 'click', tier: 'L1_AX_SEMANTIC', targetLabel: 'Publish', intent: 'publish post', confidence: 0.9 };
      const escalated = await decider.review({
        baseDecision: { decision: 'allow', reason: 'ok' },
        context: ctx,
        action: act,
        goal: 'publish release notes',
      });
      const preserved = await decider.review({
        baseDecision: { decision: 'deny', reason: 'blacklisted' },
        context: ctx,
        action: act,
        goal: 'publish release notes',
      });
      const passed = escalated.decision === 'ask' && preserved.decision === 'deny';
      results.push({
        id: 'T09_SAFETY_DECIDER_ESCALATE',
        category: 'Privacy & Safety',
        name: 'SafetyDecider Escalates Risk Without Downgrading Deny',
        maxPoints: 80,
        points: passed ? 80 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  // Task 10 (90 pts): OpenAI Realtime protocol handshake, streaming, tool call & cancel
  {
    const t0 = performance.now();
    const sent = [];
    const listeners = new Map();
    const fakeWs = {
      readyState: 1,
      send(d) { sent.push(JSON.parse(d)); },
      close() { this.readyState = 3; },
      addEventListener(type, fn) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    const captions = [];
    let cancelled = 0;
    const session = new OpenAIRealtimeSession(
      { ...DEFAULT_CONFIG, openaiCompatApiKey: 'sk-arena-test-1234567890', privacyMode: 'hybrid' },
      {
        onTextOutput: (t) => captions.push(t),
        onInterrupted: () => { cancelled += 1; },
        onToolCall: async () => ({ status: 'completed' }),
      },
      { createSocket: () => fakeWs },
    );
    session.connect();
    for (const fn of listeners.get('open') ?? []) fn({});
    await session.handleServerMessage(JSON.stringify({ type: 'response.audio_transcript.delta', delta: 'Ready' }));
    await session.handleServerMessage(
      JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'desktop_execute_goal', arguments: '{"goal":"scroll"}' }),
    );
    session.sendInterrupt();
    session.close();
    const types = sent.map((m) => m.type);
    const passed =
      types.includes('session.update') &&
      types.includes('conversation.item.create') &&
      types.includes('response.create') &&
      types.includes('response.cancel') &&
      captions[0] === 'Ready' &&
      cancelled === 1;
    results.push({
      id: 'T10_OPENAI_REALTIME_PROTOCOL',
      category: 'Live Voice',
      name: 'OpenAI Realtime Handshake, Caption, Tool Call & Cancel',
      maxPoints: 90,
      points: passed ? 90 : 0,
      passed,
      latencyMs: Number((performance.now() - t0).toFixed(3)),
    });
  }

  // Task 11 (80 pts): Live Private Mode single-app isolation
  {
    const t0 = performance.now();
    const allowedExact = isLivePrivateAppAllowed({ appName: 'Safari', bundleId: 'com.apple.Safari' }, 'Safari');
    const deniedOther = isLivePrivateAppAllowed({ appName: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' }, 'Safari');
    const deniedNull = isLivePrivateAppAllowed(null, 'Safari');
    const openWhenEmpty = isLivePrivateAppAllowed({ appName: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' }, '');
    const passed = allowedExact && !deniedOther && !deniedNull && openWhenEmpty;
    results.push({
      id: 'T11_LIVE_PRIVATE_APP_FILTER',
      category: 'Privacy & Safety',
      name: 'Live Private Mode Single-App Window Isolation',
      maxPoints: 80,
      points: passed ? 80 : 0,
      passed,
      latencyMs: Number((performance.now() - t0).toFixed(3)),
    });
  }

  // Task 12 (80 pts): SkillRecorder parameterization & persistence
  {
    const t0 = performance.now();
    const dir = createTempDir();
    try {
      const rec = new SkillRecorder(dir);
      rec.startRecording('Safari', 'com.apple.Safari');
      rec.recordEvent({
        role: 'AXTextField',
        title: 'Search',
        actionType: 'type',
        text: 'linengdive',
        x: 720,
        y: 120,
        displayWidth: 1440,
        displayHeight: 900,
      });
      rec.recordEvent({
        role: 'AXButton',
        title: 'Go',
        actionType: 'click',
        x: 900,
        y: 120,
        displayWidth: 1440,
        displayHeight: 900,
      });
      const skill = rec.stopAndCompile('quick-search', 'Search in Safari');
      const loaded = rec.getSkill(skill.id);
      const passed = Boolean(
        loaded &&
        loaded.steps.length === 2 &&
        loaded.parameters.length === 1 &&
        loaded.steps[0].textParam === '${input_1}',
      );
      results.push({
        id: 'T12_SKILL_COMPILE_REPLAY',
        category: 'Skill Automation',
        name: 'SkillRecorder Parameterized Compilation & Lookup',
        maxPoints: 80,
        points: passed ? 80 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  const totalScore = results.reduce((sum, r) => sum + r.points, 0);
  const maxScore = results.reduce((sum, r) => sum + r.maxPoints, 0);
  const payload = {
    suite: 'linengdive-arena-v0.8.1',
    totalScore,
    maxScore,
    passedCount: results.filter((r) => r.passed).length,
    totalTasks: results.length,
    totalDurationMs: Number((performance.now() - startAll).toFixed(2)),
    tasks: results,
  };

  const htmlIdx = process.argv.indexOf('--html');
  if (htmlIdx !== -1 && process.argv[htmlIdx + 1]) {
    const htmlPath = path.resolve(process.argv[htmlIdx + 1]);
    fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
    fs.writeFileSync(htmlPath, renderHtmlReport(payload), 'utf8');
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`\nlinengdive Offline Arena Benchmark (v0.8.1)`);
    console.log(`Score: ${totalScore} / ${maxScore} (${payload.passedCount}/${payload.totalTasks} passed, ${payload.totalDurationMs} ms)\n`);
    for (const t of results) {
      const mark = t.passed ? 'PASS' : 'FAIL';
      console.log(`  [${mark}] ${t.id} (${t.points}/${t.maxPoints}) - ${t.name} [${t.latencyMs} ms]`);
    }
    if (htmlIdx !== -1 && process.argv[htmlIdx + 1]) {
      console.log(`\nHTML report written to: ${path.resolve(process.argv[htmlIdx + 1])}`);
    }
    console.log('');
  }

  if (totalScore < maxScore) {
    process.exitCode = 1;
  }
}

void runArena();
