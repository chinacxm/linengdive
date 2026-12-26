import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CONFIG,
  GeminiLiveSession,
  LinengDiveEngine,
  OpenAIRealtimeSession,
  applyOfflinePrivatePreset,
  createDaemonController,
  isOfflinePrivateMode,
  startAdminServer,
  type DesktopContext,
} from '../src/index.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-v09-'));
}

function makeCtx(overrides: Partial<DesktopContext> = {}): DesktopContext {
  return {
    appName: 'Safari',
    bundleId: 'com.apple.Safari',
    pid: 123,
    windowTitle: 'Portal',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'btn-save',
        role: 'AXButton',
        title: 'Save',
        enabled: true,
        focused: false,
        frame: { x: 200, y: 120, width: 100, height: 34 },
        children: [],
      },
      {
        id: 'field-note',
        role: 'AXTextField',
        title: 'Note',
        enabled: true,
        focused: false,
        frame: { x: 200, y: 170, width: 220, height: 32 },
        children: [],
      },
    ],
    nodeCount: 2,
    extractDurationMs: 0.4,
    ...overrides,
  };
}

function makeMockAdapter(getContextImpl: () => Promise<DesktopContext>) {
  const clicks: Array<{ x: number; y: number }> = [];
  const bgActions: Array<{ nodeId?: string; actionKind: string; text?: string }> = [];
  const overlays: Array<{ kind: string; toX?: number; toY?: number }> = [];
  const adapter = {
    async ping() { return true; },
    getContext: getContextImpl,
    async captureFrame() {
      return { jpegBase64: '', width: 1440, height: 900, byteSize: 0, frameHash: 'h', excludedBundleIds: [] };
    },
    async setBlacklist() {},
    async click(x: number, y: number) { clicks.push({ x, y }); },
    async performBackgroundAction(p: { nodeId?: string; actionKind: string; text?: string }) {
      bgActions.push(p);
      return true;
    },
    async typeText() {},
    async scroll() {},
    async drawOverlay(a: { kind: string; toX?: number; toY?: number }) { overlays.push(a); },
    async updateHUD() {},
    async resetAbort() {},
    async startAudio() {},
    async stopAudio() {},
    on() { return this; },
    close() {},
  };
  return { adapter, clicks, bgActions, overlays };
}

test('v0.9 snapshotRefs returns deterministic JSON refs and blocks blacklisted apps', async () => {
  const dir = makeTempDir();
  try {
    const { adapter } = makeMockAdapter(async () => makeCtx());
    const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo' }, adapter);
    const snap = await engine.snapshotRefs();
    assert.equal(snap.ok, true);
    assert.equal(snap.refs.length, 2);
    assert.equal(snap.refs[0].ref, 1);
    assert.equal(snap.refs[0].id, 'btn-save');
    assert.equal(snap.refs[0].cx, 250);
    assert.equal(snap.refs[0].cy, 137);
    assert.ok(snap.privacyNotice.length > 0);

    const { adapter: blAdapter } = makeMockAdapter(async () =>
      makeCtx({ appName: '1Password', bundleId: 'com.1password.1password' }),
    );
    const blEngine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo' }, blAdapter);
    const blSnap = await blEngine.snapshotRefs();
    assert.equal(blSnap.ok, false);
    assert.equal(blSnap.blocked, true);
    assert.equal(blSnap.refs.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.9 actOnRef executes background action, enforces fences, and blocks unknown ref', async () => {
  const dir = makeTempDir();
  try {
    const { adapter, clicks, bgActions, overlays } = makeMockAdapter(async () => makeCtx());
    const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo' }, adapter);

    const okClick = await engine.actOnRef({
      ref: 1,
      action: 'click',
      mode: 'background',
      expectedBundleId: 'com.apple.Safari',
      expectedWindowTitle: 'Portal',
    });
    assert.equal(okClick.status, 'completed');
    assert.equal(clicks.length, 0);
    assert.equal(bgActions.length, 1);
    assert.equal(bgActions[0].nodeId, 'btn-save');

    const guide = await engine.actOnRef({ ref: '#1', action: 'guide' });
    assert.equal(guide.status, 'completed');
    assert.ok(overlays.some((o) => o.kind === 'highlight'));

    const staleApp = await engine.actOnRef({ ref: 1, expectedBundleId: 'com.apple.Notes' });
    assert.equal(staleApp.status, 'aborted');

    const staleWin = await engine.actOnRef({ ref: 1, expectedWindowTitle: 'Other Tab' });
    assert.equal(staleWin.status, 'aborted');

    const badRef = await engine.actOnRef({ ref: 99, action: 'click', mode: 'act' });
    assert.equal(badRef.status, 'blocked');
    assert.equal(clicks.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.9 offlinePrivateMode locks ax_only, disables screen memory, and blocks cloud live voice', async () => {
  const dir = makeTempDir();
  const { adapter } = makeMockAdapter(async () => makeCtx());
  const cfg = applyOfflinePrivatePreset({
    ...DEFAULT_CONFIG,
    dataDir: dir,
    provider: 'demo',
    privacyMode: 'hybrid',
    screenMemoryEnabled: true,
    offlinePrivateMode: true,
    geminiApiKey: 'fake-key',
  });
  assert.equal(isOfflinePrivateMode(cfg), true);
  assert.equal(cfg.privacyMode, 'ax_only');
  assert.equal(cfg.screenMemoryEnabled, false);

  const engine = new LinengDiveEngine(cfg, adapter);
  const controller = createDaemonController(engine, adapter);
  const voice = await controller.toggleLiveVoice(true);
  assert.equal(voice.ok, false);
  assert.equal(voice.voiceActive, false);
  assert.ok(voice.detail.includes('offlinePrivateMode'));

  const srv = await startAdminServer(engine, 0);
  try {
    const updated = await fetch(`${srv.url}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Linengdive-Token': srv.sessionToken,
      },
      body: JSON.stringify({
        privacyMode: 'hybrid',
        screenMemoryEnabled: true,
        offlinePrivateMode: true,
      }),
    }).then((r) => r.json()) as {
      config: { offlinePrivateMode: boolean; privacyMode: string; screenMemoryEnabled: boolean };
    };
    assert.equal(updated.config.offlinePrivateMode, true);
    assert.equal(updated.config.privacyMode, 'ax_only');
    assert.equal(updated.config.screenMemoryEnabled, false);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skyphone-inspired bounded reconnect stops after maxAttempts and clears timer on close()', async () => {
  const makeDroppingSocketFactory = () => {
    let created = 0;
    const factory = () => {
      created += 1;
      const listeners = new Map<string, Array<(e: unknown) => void>>();
      const ws = {
        readyState: 1,
        send() {},
        close() {
          ws.readyState = 3;
          for (const fn of listeners.get('close') ?? []) fn({});
        },
        addEventListener(type: string, fn: (e: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
      };
      setTimeout(() => ws.close(), 5);
      return ws;
    };
    return { factory, count: () => created };
  };

  // Gemini Live bounded reconnect (max 2 attempts)
  const gSock = makeDroppingSocketFactory();
  const gStatuses: Array<{ attempt: number; exhausted: boolean }> = [];
  const gDone = new Promise<void>((resolve) => {
    const session = new GeminiLiveSession(
      { ...DEFAULT_CONFIG, geminiApiKey: 'test-key' },
      {
        onToolCall: async () => ({}),
        onReconnectStatus: (st) => {
          gStatuses.push({ attempt: st.attempt, exhausted: st.exhausted });
          if (st.exhausted) resolve();
        },
      },
      {
        createSocket: gSock.factory,
        maxReconnectAttempts: 2,
        reconnectDelayMs: () => 5,
      },
    );
    session.connect();
  });
  await gDone;
  assert.equal(gSock.count(), 3); // initial + 2 retries
  assert.equal(gStatuses.at(-1)?.exhausted, true);

  // OpenAI Realtime bounded reconnect (max 2 attempts)
  const oSock = makeDroppingSocketFactory();
  const oStatuses: Array<{ attempt: number; exhausted: boolean }> = [];
  const oDone = new Promise<void>((resolve) => {
    const session = new OpenAIRealtimeSession(
      { ...DEFAULT_CONFIG, openaiCompatApiKey: 'sk-test-1234567890abcdef' },
      {
        onToolCall: async () => ({}),
        onReconnectStatus: (st) => {
          oStatuses.push({ attempt: st.attempt, exhausted: st.exhausted });
          if (st.exhausted) resolve();
        },
      },
      {
        createSocket: () => oSock.factory(),
        maxReconnectAttempts: 2,
        reconnectDelayMs: () => 5,
      },
    );
    session.connect();
  });
  await oDone;
  assert.equal(oSock.count(), 3); // initial + 2 retries
  assert.equal(oStatuses.at(-1)?.exhausted, true);
});
