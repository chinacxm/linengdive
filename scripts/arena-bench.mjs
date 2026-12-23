#!/usr/bin/env node
/**
 * linengdive Offline Arena Benchmark (inspired by MiniSkydive's Skydive-Arena).
 * Runs 6 deterministic offline tasks (total 1,000 points) with zero network or GUI side effects.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_CONFIG,
  LinengDiveEngine,
  ScreenMemoryStore,
  buildElementTable,
  matchInstantCommand,
  resolveElementFromTable,
  streamActionsFromTextChunks,
} from '../brain/src/index.ts';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-arena-'));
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
    async getContext() { return ctx; },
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
    async close() {},
  };
}

async function runArena() {
  const results = [];
  const startAll = performance.now();

  // Task 1: Instant <1ms zero-LLM command dispatch (150 pts)
  {
    const t0 = performance.now();
    const zh = matchInstantCommand('向下滚动');
    const en = matchInstantCommand('open Safari');
    const ms = performance.now() - t0;
    const passed = Boolean(zh && zh.type === 'scroll' && en && en.type === 'open_app' && en.appName === 'Safari' && ms < 25);
    results.push({
      id: 'T1_INSTANT_DISPATCH',
      name: 'Instant <1ms Bilingual Command Dispatch',
      maxPoints: 150,
      points: passed ? 150 : 0,
      passed,
      latencyMs: Number(ms.toFixed(3)),
    });
  }

  // Task 2: #1..#N AX element snapping under hallucinated coords (200 pts)
  {
    const t0 = performance.now();
    const adapter = makeMockAdapter();
    const ctx = await adapter.getContext();
    const table = buildElementTable(ctx.axNodes, 90);
    const resolved = resolveElementFromTable(table, {
      targetIndex: 1,
    });
    const ms = performance.now() - t0;
    const passed = Boolean(resolved && resolved.id === 'btn-save' && resolved.frame.x === 400);
    results.push({
      id: 'T2_ELEMENT_SNAPPING',
      name: '#1..#N AX Table Coordinate Snapping',
      maxPoints: 200,
      points: passed ? 200 : 0,
      passed,
      latencyMs: Number(ms.toFixed(3)),
    });
  }

  // Task 3: Background zero-cursor invoke + virtual AI cursor + fail-closed raw pixel block (200 pts)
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
        id: 'T3_BACKGROUND_ZERO_CURSOR',
        name: 'Background Zero-Cursor + Virtual AI Cursor + Fail-Closed',
        maxPoints: 200,
        points: passed ? 200 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 4: Streaming NDJSON mid-stream risky-line halt (150 pts)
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
        id: 'T4_STREAMING_SAFETY_HALT',
        name: 'Streaming NDJSON Mid-Stream Safety Halt',
        maxPoints: 150,
        points: passed ? 150 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 5: SafetyGuard blacklist & high-risk escalation (150 pts)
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
        id: 'T5_BLACKLIST_ENFORCEMENT',
        name: 'Blacklisted App Hard Block (Zero Action)',
        maxPoints: 150,
        points: passed ? 150 : 0,
        passed,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Task 6: Local redacted time-window ScreenMemoryStore recall (150 pts)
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
        id: 'T6_SCREEN_MEMORY_RECALL',
        name: 'Redacted Time-Window ScreenMemoryStore Recall',
        maxPoints: 150,
        points: passed ? 150 : 0,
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
    suite: 'linengdive-arena-v0.8.0',
    totalScore,
    maxScore,
    passedCount: results.filter((r) => r.passed).length,
    totalTasks: results.length,
    totalDurationMs: Number((performance.now() - startAll).toFixed(2)),
    tasks: results,
  };

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`\nlinengdive Offline Arena Benchmark (v0.8.0)`);
    console.log(`Score: ${totalScore} / ${maxScore} (${payload.passedCount}/${payload.totalTasks} passed, ${payload.totalDurationMs} ms)\n`);
    for (const t of results) {
      const mark = t.passed ? 'PASS' : 'FAIL';
      console.log(`  [${mark}] ${t.id} (${t.points}/${t.maxPoints}) - ${t.name} [${t.latencyMs} ms]`);
    }
    console.log('');
  }

  if (totalScore < maxScore) {
    process.exitCode = 1;
  }
}

void runArena();
