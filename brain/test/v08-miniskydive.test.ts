import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_CONFIG,
  LinengDiveEngine,
  OpenAIRealtimeSession,
  ScreenMemoryStore,
  redactSecretsInText,
  resolveOpenAIRealtimeUrl,
  startAdminServer,
  type NativeAdapter,
  type OverlayAnnotation,
} from '../src/index.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-v08-'));
}

function makeFakeSocket() {
  const sent: string[] = [];
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const ws = {
    readyState: 1,
    sent,
    send(data: string) {
      sent.push(data);
    },
    close() {
      ws.readyState = 3;
      for (const fn of listeners.get('close') ?? []) fn({});
    },
    addEventListener(type: string, listener: (e: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    emitEvent(type: string, payload: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(payload);
    },
  };
  return ws;
}

function makeMockAdapter(): NativeAdapter & { overlays: OverlayAnnotation[] } {
  const overlays: OverlayAnnotation[] = [];
  return {
    overlays,
    async ping() { return true; },
    async getContext() {
      return {
        appName: 'Terminal',
        bundleId: 'com.apple.Terminal',
        pid: 42,
        windowTitle: 'zsh',
        displayWidth: 1440,
        displayHeight: 900,
        axNodes: [
          {
            id: 'line-1',
            role: 'AXStaticText',
            title: 'Build failed with ECONNREFUSED 5432',
            enabled: true,
            focused: false,
            frame: { x: 10, y: 20, width: 200, height: 20 },
            children: [],
          },
          {
            id: 'pw-1',
            role: 'AXSecureTextField',
            title: 'Password',
            value: 'supersecret123',
            enabled: true,
            focused: false,
            frame: { x: 10, y: 50, width: 200, height: 20 },
            children: [],
          },
        ],
        nodeCount: 2,
        extractDurationMs: 1.0,
      };
    },
    async captureFrame() {
      return { jpegBase64: '', width: 1440, height: 900, byteSize: 0, frameHash: 'h', excludedBundleIds: [] };
    },
    async setBlacklist() {},
    async click() {},
    async performBackgroundAction() { return true; },
    async typeText() {},
    async scroll() {},
    async drawOverlay(a) { overlays.push(a); },
    async updateHUD() {},
    async resetAbort() {},
  };
}

test('OpenAIRealtimeSession URL resolution and bidirectional protocol framing', async () => {
  assert.equal(
    resolveOpenAIRealtimeUrl({ apiBaseUrl: '', liveModel: 'gpt-4o-realtime-preview' }),
    'wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview',
  );
  assert.equal(
    resolveOpenAIRealtimeUrl({ apiBaseUrl: 'https://proxy.example.com/v1', liveModel: 'rt-1' }),
    'wss://proxy.example.com/v1/realtime?model=rt-1',
  );

  const socket = makeFakeSocket();
  const audioChunks: string[] = [];
  const textChunks: string[] = [];
  let interrupted = 0;
  let capturedHeaders: Record<string, string> = {};

  const session = new OpenAIRealtimeSession(
    {
      ...DEFAULT_CONFIG,
      openaiCompatApiKey: 'sk-test-1234567890abcdef',
      liveProtocol: 'openai_realtime',
      liveModel: 'gpt-4o-realtime-preview',
      privacyMode: 'hybrid',
    },
    {
      onAudioOutput: (b64) => audioChunks.push(b64),
      onTextOutput: (txt) => textChunks.push(txt),
      onInterrupted: () => { interrupted += 1; },
      onToolCall: async (call) => ({ status: 'completed', goal: call.args.goal }),
    },
    {
      createSocket: (_url, headers) => {
        capturedHeaders = headers;
        return socket;
      },
    },
  );

  session.connect();
  assert.equal(capturedHeaders.Authorization, 'Bearer sk-test-1234567890abcdef');
  assert.equal(capturedHeaders['OpenAI-Beta'], 'realtime=v1');

  socket.emitEvent('open', {});
  const initPayload = JSON.parse(socket.sent[0]) as { type: string; session: { modalities: string[] } };
  assert.equal(initPayload.type, 'session.update');
  assert.deepEqual(initPayload.session.modalities, ['text', 'audio']);

  assert.equal(session.sendAudioChunk('AAAA'), true);
  assert.equal(JSON.parse(socket.sent[1]).type, 'input_audio_buffer.append');

  assert.equal(session.sendVideoFrame('JPEGB64', 'hash1', 1000), true);
  assert.equal(session.sendVideoFrame('JPEGB64', 'hash2', 1200), false); // 1 FPS gated
  assert.equal(session.sendVideoFrame('JPEGB64', 'hash1', 2500), false); // unchanged hash gated

  await session.handleServerMessage(JSON.stringify({ type: 'response.audio.delta', delta: 'PCM24K' }));
  await session.handleServerMessage(JSON.stringify({ type: 'response.audio_transcript.delta', delta: 'Hello!' }));
  await session.handleServerMessage(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
  assert.deepEqual(audioChunks, ['PCM24K']);
  assert.deepEqual(textChunks, ['Hello!']);
  assert.equal(interrupted, 1);

  await session.handleServerMessage(
    JSON.stringify({
      type: 'response.function_call_arguments.done',
      call_id: 'call_42',
      name: 'desktop_execute_goal',
      arguments: JSON.stringify({ goal: 'open Safari' }),
    }),
  );
  const lastTwo = socket.sent.slice(-2).map((s) => JSON.parse(s) as { type: string });
  assert.equal(lastTwo[0].type, 'conversation.item.create');
  assert.equal(lastTwo[1].type, 'response.create');

  session.sendInterrupt();
  assert.equal(JSON.parse(socket.sent.at(-1)!).type, 'response.cancel');
  session.close();
});

test('ScreenMemoryStore enforces opt-in, blacklist, password skipping, and secret redaction', () => {
  const dir = makeTempDir();
  try {
    const store = new ScreenMemoryStore(dir);
    const now = Date.now();
    const redacted = redactSecretsInText('key=sk-1234567890abcdefghijklmnop Bearer abcdefghijklmnopqrstuvwx');
    assert.ok(!redacted.includes('sk-1234567890'));
    assert.ok(redacted.includes('[REDACTED_API_KEY]'));
    assert.ok(redacted.includes('Bearer [REDACTED]'));

    const ctx = {
      appName: 'Terminal',
      bundleId: 'com.apple.Terminal',
      pid: 1,
      windowTitle: 'dev',
      displayWidth: 1440,
      displayHeight: 900,
      axNodes: [
        {
          id: 'n1',
          role: 'AXStaticText',
          title: 'ghp_123456789012345678901234567890',
          enabled: true,
          focused: false,
          frame: { x: 0, y: 0, width: 10, height: 10 },
          children: [],
        },
        {
          id: 'n2',
          role: 'AXSecureTextField',
          title: 'Password',
          value: 'do-not-store-this',
          enabled: true,
          focused: false,
          frame: { x: 0, y: 20, width: 10, height: 10 },
          children: [],
        },
      ],
      nodeCount: 2,
      extractDurationMs: 0.5,
    };

    assert.equal(store.record(ctx, { enabled: false }), null);
    assert.equal(
      store.record({ ...ctx, bundleId: 'com.1password.1password', appName: '1Password' }, {
        enabled: true,
        blacklist: DEFAULT_CONFIG.appBlacklist,
      }),
      null,
    );

    const saved = store.record(ctx, {
      enabled: true,
      blacklist: DEFAULT_CONFIG.appBlacklist,
      extraSummary: 'deploy error',
      nowMs: now - 2 * 60_000,
    });
    assert.ok(saved);
    assert.ok(saved.summary.includes('[REDACTED_GITHUB_TOKEN]'));
    assert.ok(!saved.summary.includes('do-not-store-this'));

    assert.equal(store.query({ sinceMinutes: 5, keyword: 'deploy' }, now).length, 1);
    assert.equal(store.query({ sinceMinutes: 1, keyword: 'deploy' }, now).length, 0);
    store.clear();
    assert.equal(store.count(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AdminServer exposes v0.8.0 config flags and /api/memory endpoints with CSRF protection', async () => {
  const dir = makeTempDir();
  const adapter = makeMockAdapter();
  const engine = new LinengDiveEngine(
    { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', screenMemoryEnabled: true, privacyMode: 'ax_only' },
    adapter,
  );
  const srv = await startAdminServer(engine, 0);
  try {
    const state1 = await fetch(`${srv.url}/api/state`).then((r) => r.json()) as {
      config: { liveProtocol: string; virtualCursorEnabled: boolean; screenMemoryEnabled: boolean };
    };
    assert.equal(state1.config.liveProtocol, 'gemini_live');
    assert.equal(state1.config.virtualCursorEnabled, true);
    assert.equal(state1.config.screenMemoryEnabled, true);

    const updated = await fetch(`${srv.url}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Linengdive-Token': srv.sessionToken,
      },
      body: JSON.stringify({ liveProtocol: 'openai_realtime', virtualCursorEnabled: false }),
    }).then((r) => r.json()) as { config: { liveProtocol: string; virtualCursorEnabled: boolean } };
    assert.equal(updated.config.liveProtocol, 'openai_realtime');
    assert.equal(updated.config.virtualCursorEnabled, false);

    // Record memory via engine observation
    await engine.executeGoal('scroll down', { mode: 'dry-run' });
    const mem = await fetch(`${srv.url}/api/memory?sinceMinutes=5&q=ECONNREFUSED`).then((r) => r.json()) as {
      total: number;
      entries: Array<{ summary: string }>;
    };
    assert.equal(mem.total >= 1, true);
    assert.equal(mem.entries.length, 1);
    assert.ok(!mem.entries[0].summary.includes('supersecret123'));

    // Unauthenticated clear must fail
    const denyRes = await fetch(`${srv.url}/api/memory/clear`, { method: 'POST' });
    assert.equal(denyRes.status, 401);

    const clrRes = await fetch(`${srv.url}/api/memory/clear`, {
      method: 'POST',
      headers: { 'X-Linengdive-Token': srv.sessionToken },
    }).then((r) => r.json()) as { ok: boolean; total: number };
    assert.equal(clrRes.ok, true);
    assert.equal(clrRes.total, 0);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Offline arena-bench.mjs scores 1000/1000 across 12 tasks and generates standalone HTML report', () => {
  const dir = makeTempDir();
  const reportPath = path.join(dir, 'arena-report.html');
  try {
    const out = execFileSync(
      process.execPath,
      ['--experimental-strip-types', 'scripts/arena-bench.mjs', '--json', '--html', reportPath],
      { encoding: 'utf8', timeout: 20_000 },
    );
    const parsed = JSON.parse(out) as { totalScore: number; maxScore: number; passedCount: number; totalTasks: number };
    assert.equal(parsed.totalScore, 1000);
    assert.equal(parsed.maxScore, 1000);
    assert.equal(parsed.passedCount, 12);
    assert.equal(parsed.totalTasks, 12);
    const html = fs.readFileSync(reportPath, 'utf8');
    assert.ok(html.includes('linengdive Offline Arena Benchmark'));
    assert.ok(html.includes('1000 / 1000'));
    assert.ok(html.includes('T12_SKILL_COMPILE_REPLAY'));
    assert.ok(!html.includes('https://'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
