import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CostTracker,
  DEFAULT_CONFIG,
  LinengDiveEngine,
  TraceStore,
  createDaemonController,
  findBestAXNode,
  resolveOpenAIRealtimeUrl,
  type DesktopContext,
} from '../src/index.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-v081-'));
}

function makeCtx(overrides: Partial<DesktopContext> = {}): DesktopContext {
  return {
    appName: 'Notes',
    bundleId: 'com.apple.Notes',
    pid: 100,
    windowTitle: 'Document A',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'save-btn',
        role: 'AXButton',
        title: 'Save',
        enabled: true,
        focused: false,
        frame: { x: 200, y: 120, width: 80, height: 32 },
        children: [],
      },
      {
        id: 'cancel-btn',
        role: 'AXButton',
        title: 'Cancel',
        enabled: true,
        focused: false,
        frame: { x: 300, y: 120, width: 80, height: 32 },
        children: [],
      },
    ],
    nodeCount: 2,
    extractDurationMs: 0.5,
    ...overrides,
  };
}

function makeMockAdapter(getContextImpl: () => Promise<DesktopContext>) {
  const clicks: Array<{ x: number; y: number }> = [];
  const typed: string[] = [];
  const huds: Array<{ state: string; text: string }> = [];
  const adapter = {
    async ping() { return true; },
    getContext: getContextImpl,
    async captureFrame() {
      return { jpegBase64: '', width: 1440, height: 900, byteSize: 0, frameHash: 'h', excludedBundleIds: [] };
    },
    async setBlacklist() {},
    async click(x: number, y: number) { clicks.push({ x, y }); },
    async typeText(t: string) { typed.push(t); },
    async scroll() {},
    async drawOverlay() {},
    async updateHUD(state: string, text: string) { huds.push({ state, text }); },
    async resetAbort() {},
    on() { return this; },
    close() {},
  };
  return { adapter, clicks, typed, huds };
}

test('Audit Fix: dry-run and guide modes never trigger Antigravity handoff', async () => {
  const dir = makeTempDir();
  try {
    let handoffs = 0;
    const { adapter, huds } = makeMockAdapter(async () => makeCtx());
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const controller = createDaemonController(engine, adapter, {
      onAgentHandoff: async () => {
        handoffs += 1;
        return { ok: true, detail: 'called' };
      },
    });
    await controller.handleGoalSubmitted({ goal: 'run test', mode: 'dry-run' });
    await controller.handleGoalSubmitted({ goal: 'run test', mode: 'guide' });
    assert.equal(handoffs, 0);
    assert.ok(huds.some((h) => h.text.includes('未实际调用外部工具')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: ax_only mode does not blindly re-click same target when UI does not change', async () => {
  const dir = makeTempDir();
  try {
    const { adapter, clicks } = makeMockAdapter(async () => makeCtx());
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const res = await engine.executeGoalLoop('Save', { mode: 'act', settleDelayMs: 0 });
    assert.equal(clicks.length, 1);
    assert.ok(res.summary.includes('[unverified]'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: ObservationEnvelope aborts when windowTitle changes inside same app', async () => {
  const dir = makeTempDir();
  try {
    let count = 0;
    const { adapter, clicks } = makeMockAdapter(async () => {
      count += 1;
      return makeCtx({ windowTitle: count === 1 ? 'Document A' : 'Document B' });
    });
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const res = await engine.executeGoal('Save', { mode: 'act' });
    assert.equal(res.status, 'aborted');
    assert.equal(clicks.length, 0);
    assert.ok(res.summary.includes('stale_envelope_window_changed'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: main loop fails closed when pre-dispatch getContext() throws', async () => {
  const dir = makeTempDir();
  try {
    let count = 0;
    const { adapter, clicks } = makeMockAdapter(async () => {
      count += 1;
      if (count >= 2) throw new Error('AX ipc failed');
      return makeCtx({ windowTitle: 'Document A' });
    });
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const res = await engine.executeGoal('Save', { mode: 'act' });
    assert.equal(res.status, 'aborted');
    assert.equal(clicks.length, 0);
    assert.ok(res.summary.includes('stale_envelope_context_unavailable'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: streaming plan aborts on windowTitle change inside same app', async () => {
  const dir = makeTempDir();
  try {
    let count = 0;
    const { adapter, clicks } = makeMockAdapter(async () => {
      count += 1;
      return makeCtx({ windowTitle: count === 1 ? 'Document A' : 'Document B' });
    });
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const res = await engine.executeStreamingPlan(
      'stream click',
      (async function* () {
        yield '{"type":"click","tier":"L1_AX_SEMANTIC","x":120,"y":240,"intent":"click save","confidence":0.9}\n';
      })(),
      { mode: 'act' },
    );
    assert.equal(res.status, 'aborted');
    assert.equal(clicks.length, 0);
    assert.ok(res.summary.includes('stale_envelope_window_changed'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: streaming plan fails closed when pre-dispatch getContext() throws', async () => {
  const dir = makeTempDir();
  try {
    let count = 0;
    const { adapter, clicks } = makeMockAdapter(async () => {
      count += 1;
      if (count >= 2) throw new Error('UIA ipc failed');
      return makeCtx({ windowTitle: 'Document A' });
    });
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const res = await engine.executeStreamingPlan(
      'stream click',
      (async function* () {
        yield '{"type":"click","tier":"L1_AX_SEMANTIC","x":120,"y":240,"intent":"click save","confidence":0.9}\n';
      })(),
      { mode: 'act' },
    );
    assert.equal(res.status, 'aborted');
    assert.equal(clicks.length, 0);
    assert.ok(res.summary.includes('stale_envelope_context_unavailable'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: click refuses missing coordinates instead of falling back to (0, 0)', async () => {
  const dir = makeTempDir();
  try {
    const { adapter, clicks } = makeMockAdapter(async () => makeCtx({ axNodes: [], nodeCount: 0 }));
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const res = await engine.executeStreamingPlan(
      'bad click',
      (async function* () {
        yield '{"type":"click","tier":"L1_AX_SEMANTIC","intent":"click missing","confidence":0.9}\n';
      })(),
      { mode: 'act' },
    );
    assert.equal(res.status, 'blocked');
    assert.equal(clicks.length, 0);
    assert.ok(res.summary.includes('0,0'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: findBestAXNode rejects weak partial token overlap ("Save as PDF" vs "Save")', () => {
  const ctx = makeCtx();
  assert.equal(findBestAXNode(ctx.axNodes, 'Save as PDF'), null);
  assert.equal(findBestAXNode(ctx.axNodes, 'Save')?.id, 'save-btn');
});

test('Audit Fix: logTrace redacts typed action text in traces.jsonl', async () => {
  const dir = makeTempDir();
  try {
    const { adapter } = makeMockAdapter(async () => makeCtx());
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only', highRiskConfirm: false },
      adapter,
    );
    await engine.executeStreamingPlan(
      'type private note',
      (async function* () {
        yield '{"type":"type","tier":"L1_AX_SEMANTIC","text":"my-private-draft-text","intent":"type note","confidence":0.9}\n';
      })(),
      { mode: 'act' },
    );
    const raw = fs.readFileSync(path.join(dir, 'traces.jsonl'), 'utf8');
    assert.ok(!raw.includes('my-private-draft-text'));
    assert.ok(raw.includes('[REDACTED_INPUT len=21]'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: resolveOpenAIRealtimeUrl ignores Gemini model names', () => {
  assert.equal(
    resolveOpenAIRealtimeUrl({ apiBaseUrl: '', liveModel: 'gemini-2.5-flash-native-audio-preview' }),
    'wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview',
  );
});

test('Audit Fix: TraceStore enforces disk retention cap on traces.jsonl', () => {
  const dir = makeTempDir();
  try {
    const store = new TraceStore(dir, { maxEntries: 3 });
    for (let i = 1; i <= 6; i++) {
      store.append({
        id: `tr_${i}`,
        sessionId: 's1',
        timestamp: new Date().toISOString(),
        appName: 'Notes',
        bundleId: 'com.apple.Notes',
        windowTitle: `Doc ${i}`,
        tier: 'L1_AX_SEMANTIC',
        action: { type: 'done', tier: 'L1_AX_SEMANTIC', intent: `step ${i}`, confidence: 1 },
        safety: { decision: 'allow', reason: 'ok' },
        durationMs: 1,
        outcome: 'ok',
      });
    }
    const diskLines = fs
      .readFileSync(path.join(dir, 'traces.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean);
    assert.equal(diskLines.length, 3);
    assert.deepEqual(
      store.list(10).map((e) => e.id),
      ['tr_6', 'tr_5', 'tr_4'],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: CostTracker persists daily spend across instances and resets on date rollover', () => {
  const dir = makeTempDir();
  try {
    const t1 = new CostTracker(0.05, { dataDir: dir });
    t1.record('L2_VISUAL_CU', 100_000, 10_000, 'gemini-2.5-flash');
    const spent1 = t1.getSummary().totalEstimatedUsd;
    assert.ok(spent1 > 0);

    // Second instance (e.g. MCP server or restarted daemon) loads the exact same daily spend
    const t2 = new CostTracker(0.05, { dataDir: dir });
    assert.equal(t2.getSummary().totalEstimatedUsd, spent1);

    // Stale yesterday file resets cleanly to 0
    fs.writeFileSync(
      path.join(dir, 'cost-daily.json'),
      JSON.stringify({ date: '1999-01-01', entries: [{ tier: 'L2_VISUAL_CU', inputTokens: 1, outputTokens: 1, estimatedUsd: 99, timestamp: '1999-01-01T00:00:00Z' }] }),
      'utf8',
    );
    assert.equal(t2.getSummary().totalEstimatedUsd, 0);
    assert.equal(t2.getSummary().budgetExceeded, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Fix: engine.replaySkill substitutes ${param} variables and rejects missing required params', async () => {
  const dir = makeTempDir();
  try {
    const { adapter, typed, clicks } = makeMockAdapter(async () => makeCtx());
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only', highRiskConfirm: false },
      adapter,
    );
    engine.recorder.startRecording('Notes', 'com.apple.Notes');
    engine.recorder.recordEvent({
      role: 'AXTextField',
      title: 'Body',
      actionType: 'type',
      text: 'placeholder',
      displayWidth: 1440,
      displayHeight: 900,
    });
    engine.recorder.recordEvent({
      role: 'AXButton',
      title: 'Save',
      actionType: 'click',
      x: 240,
      y: 136,
      displayWidth: 1440,
      displayHeight: 900,
    });
    const skill = engine.recorder.stopAndCompile('save-note', 'Type body and save');

    const missing = await engine.replaySkill(skill.id, {}, { mode: 'act' });
    assert.equal(missing.status, 'missing_param');
    assert.equal(typed.length, 0);

    const ok = await engine.replaySkill(skill.id, { input_1: 'hello v0.8.2' }, { mode: 'act' });
    assert.equal(ok.status, 'completed');
    assert.deepEqual(typed, ['hello v0.8.2']);
    assert.equal(clicks.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
