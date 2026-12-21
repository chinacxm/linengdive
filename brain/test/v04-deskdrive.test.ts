import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppNotesStore, detectSecretInText } from '../src/app-notes.ts';
import { startAdminServer } from '../src/admin-server.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { LinengDiveEngine } from '../src/engine.ts';
import { PersistentCLISession } from '../src/persistent-cli.ts';
import {
  ANTHROPIC_API_VERSION,
  DEFAULT_CLAUDE_L1_MODEL,
  DEFAULT_CLAUDE_L2_MODEL,
  UnifiedModelProvider,
  resolveClaudeModel,
} from '../src/provider.ts';
import type { CaptureFrame, DesktopContext, NativeAdapter } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

test('resolveClaudeModel selects Claude defaults when non-Claude model is configured', () => {
  assert.equal(resolveClaudeModel('gemini-3.5-flash-lite', DEFAULT_CLAUDE_L1_MODEL), 'claude-haiku-4-5');
  assert.equal(resolveClaudeModel('gemini-3.6-flash', DEFAULT_CLAUDE_L2_MODEL), 'claude-sonnet-4-6');
  assert.equal(resolveClaudeModel('claude-opus-4-6', DEFAULT_CLAUDE_L2_MODEL), 'claude-opus-4-6');
  assert.equal(resolveClaudeModel('sonnet', DEFAULT_CLAUDE_L2_MODEL), 'sonnet');
});

test('UnifiedModelProvider supports native Anthropic Claude Messages API for L1 AX, L2 Vision, and testConnection', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    captured.push({ url, headers, body });

    const isVision = Array.isArray((body.messages as Array<{ content: unknown }>)[0]?.content);
    const replyJson = isVision
      ? JSON.stringify({ type: 'click', x: 320, y: 240, targetLabel: 'Export', intent: 'Click Export via Claude Vision', confidence: 0.91 })
      : JSON.stringify({ type: 'click', targetNodeId: 'ax_1', x: 140, y: 215, intent: 'Click Dark Mode via Claude AX', confidence: 0.94 });

    return new Response(
      JSON.stringify({
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: replyJson }],
        usage: { input_tokens: 120, output_tokens: 34 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const provider = new UnifiedModelProvider({
      ...DEFAULT_CONFIG,
      provider: 'anthropic',
      anthropicApiKey: 'sk-ant-test-key-123456',
      apiBaseUrl: 'https://api.anthropic.example',
      l1Model: 'gemini-3.5-flash-lite', // should auto-map to claude-haiku-4-5
      l2Model: 'claude-opus-4-6',
    });

    assert.equal(provider.isConfigured(), true);

    const axRes = await provider.planFromAX('Enable Dark Mode', 'System Settings', [
      {
        id: 'ax_1',
        role: 'AXButton',
        title: 'Dark Mode',
        enabled: true,
        focused: false,
        frame: { x: 100, y: 200, width: 80, height: 30 },
        children: [],
      },
    ]);
    assert.equal(axRes.action.type, 'click');
    assert.equal(axRes.action.tier, 'L1_AX_SEMANTIC');
    assert.equal(axRes.inputTokens, 120);
    assert.equal(axRes.outputTokens, 34);
    assert.equal(captured[0].url, 'https://api.anthropic.example/v1/messages');
    assert.equal(captured[0].headers['x-api-key'], 'sk-ant-test-key-123456');
    assert.equal(captured[0].headers['anthropic-version'], ANTHROPIC_API_VERSION);
    assert.equal(captured[0].body.model, 'claude-haiku-4-5');

    const frame: CaptureFrame = {
      jpegBase64: Buffer.from('fake-jpeg').toString('base64'),
      width: 1280,
      height: 800,
      byteSize: 9,
      frameHash: 'abc123',
      excludedBundleIds: [],
    };
    const visRes = await provider.planFromScreenshot('Click Export', 'Figma', frame);
    assert.equal(visRes.action.tier, 'L2_VISUAL_CU');
    assert.equal(visRes.action.x, 320);
    assert.equal(captured[1].body.model, 'claude-opus-4-6');
    const visContent = (captured[1].body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
    assert.equal(visContent[0].type, 'image');
    assert.equal((visContent[0].source as Record<string, string>).media_type, 'image/jpeg');

    const conn = await provider.testConnection();
    assert.equal(conn.ok, true);
    assert.match(conn.detail, /claude-haiku-4-5/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('PersistentCLISession keeps a single warm NDJSON process alive across multiple turns', async () => {
  const script = `
    const readline = require('node:readline');
    let count = 0;
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      count += 1;
      const msg = JSON.parse(line);
      process.stdout.write(JSON.stringify({ type: 'result', result: JSON.stringify({ turn: count, echo: msg.message.content }) }) + '\\n');
    });
  `;
  const session = new PersistentCLISession({
    binary: process.execPath,
    args: ['-e', script],
  });

  try {
    const r1 = JSON.parse(await session.sendTurn('first', 5000));
    const r2 = JSON.parse(await session.sendTurn('second', 5000));
    const r3 = JSON.parse(await session.sendTurn('third', 5000));
    assert.deepEqual(r1, { turn: 1, echo: 'first' });
    assert.deepEqual(r2, { turn: 2, echo: 'second' });
    assert.deepEqual(r3, { turn: 3, echo: 'third' });
    assert.equal(session.getSpawnCount(), 1);
  } finally {
    session.close();
  }
});

test('AppNotesStore rejects API keys, tokens, and passwords in Per-App Notes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-notes-sec-'));
  try {
    const store = new AppNotesStore(tmpDir);
    assert.ok(detectSecretInText('use key sk-ant-api03-abcdef1234567890'));
    assert.ok(detectSecretInText('my token AIzaSyD1234567890abcdef123456'));
    assert.ok(detectSecretInText('密码: supersecret123'));

    assert.throws(() => store.addNote('Mail', 'API key sk-ant-api03-abcdef1234567890'), /Rejected note/);
    assert.throws(() => store.addNote('Safari', 'password=hunter2'), /Rejected note/);
    assert.throws(() => store.addNote('Notes', '密码：123456'), /Rejected note/);

    // Legitimate non-secret note succeeds
    store.addNote('Mail', 'Always greet politely in Chinese');
    assert.deepEqual(store.getForApp('Mail'), ['Always greet politely in Chinese']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LinengDiveEngine aborts stale click when frontmost app changes mid-planning (envelope fence)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-fence-'));
  let ctxCall = 0;
  let clickCalls = 0;

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async (): Promise<DesktopContext> => {
      ctxCall += 1;
      return {
        appName: ctxCall === 1 ? 'Safari' : 'Mail',
        bundleId: ctxCall === 1 ? 'com.apple.Safari' : 'com.apple.mail',
        pid: ctxCall === 1 ? 10 : 20,
        windowTitle: ctxCall === 1 ? 'Docs' : 'Inbox',
        displayWidth: 1440,
        displayHeight: 900,
        axNodes: [
          {
            id: 'ax_ok',
            role: 'AXButton',
            title: 'Continue',
            enabled: true,
            focused: false,
            frame: { x: 100, y: 100, width: 90, height: 30 },
            children: [],
          },
        ],
        nodeCount: 10,
        extractDurationMs: 4,
      };
    },
    captureFrame: async () => { throw new Error('unused'); },
    setBlacklist: async () => {},
    click: async () => { clickCalls += 1; },
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async () => {},
    resetAbort: async () => {},
  };

  try {
    const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir }, mockAdapter);
    const res = await engine.executeGoal('Continue', { mode: 'act' });
    assert.equal(res.status, 'aborted');
    assert.match(res.summary, /stale_envelope_app_changed/);
    assert.equal(clickCalls, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LinengDiveEngine uses native Confirm card for high-risk actions and passes 300ms calmMs on click', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-confirm-'));
  let approveNext = false;
  const clicks: Array<{ x: number; y: number; calmMs?: number }> = [];

  const mockContext: DesktopContext = {
    appName: 'Finder',
    bundleId: 'com.apple.finder',
    pid: 12,
    windowTitle: 'Trash',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'ax_del',
        role: 'AXButton',
        title: 'Delete Draft',
        enabled: true,
        focused: false,
        frame: { x: 200, y: 200, width: 100, height: 30 },
        children: [],
      },
    ],
    nodeCount: 10,
    extractDurationMs: 3,
  };

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => mockContext,
    captureFrame: async () => { throw new Error('unused'); },
    setBlacklist: async () => {},
    click: async (x, y, _b, _c, calmMs) => { clicks.push({ x, y, calmMs }); },
    requestConfirm: async () => approveNext,
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async () => {},
    resetAbort: async () => {},
  };

  try {
    const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir }, mockAdapter);

    approveNext = false;
    const denied = await engine.executeGoal('Delete Draft', { mode: 'act' });
    assert.equal(denied.status, 'blocked');
    assert.equal(clicks.length, 0);

    approveNext = true;
    const approved = await engine.executeGoal('Delete Draft', { mode: 'act' });
    assert.equal(approved.status, 'completed');
    assert.equal(clicks.length, 1);
    assert.equal(clicks[0].calmMs, 300);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AdminServer accepts anthropic provider and rejects secret Per-App Notes with HTTP 400', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-admin-v04-'));
  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => ({
      appName: 'Finder',
      bundleId: 'com.apple.finder',
      pid: 1,
      windowTitle: 'Home',
      displayWidth: 1440,
      displayHeight: 900,
      axNodes: [],
      nodeCount: 1,
      extractDurationMs: 1,
    }),
    captureFrame: async () => { throw new Error('unused'); },
    setBlacklist: async () => {},
    click: async () => {},
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async () => {},
    resetAbort: async () => {},
  };
  const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo', adminPort: 0 }, mockAdapter);
  const handle = await startAdminServer(engine, 0);
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Linengdive-Token': handle.sessionToken };
    const cfgResp = await fetch(`${handle.url}/api/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ provider: 'anthropic', l1Model: 'claude-haiku-4-5', l2Model: 'claude-sonnet-4-6' }),
    });
    assert.equal(cfgResp.status, 200);
    const cfgData = (await cfgResp.json()) as { config: { provider: string; l1Model: string } };
    assert.equal(cfgData.config.provider, 'anthropic');
    assert.equal(cfgData.config.l1Model, 'claude-haiku-4-5');

    const badNoteResp = await fetch(`${handle.url}/api/notes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ appKey: 'Mail', note: 'my key is sk-ant-api03-1234567890abcdef' }),
    });
    assert.equal(badNoteResp.status, 400);
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI doctor --json and connect/disconnect preserve unrelated MCP host entries', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string };
  const cliPath = path.join(REPO_ROOT, 'scripts', 'cli.mjs');
  const doctorOut = execFileSync(process.execPath, [cliPath, 'doctor', '--json'], { encoding: 'utf8' });
  const report = JSON.parse(doctorOut) as { version: string; ok: boolean; providers: { clis: unknown[] } };
  assert.equal(report.version, pkg.version);
  assert.equal(report.ok, true);
  assert.equal(report.providers.clis.length, 4);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-cli-home-'));
  try {
    // Claude Code JSON host test: preserve unrelated existing MCP entry
    const claudeFile = path.join(tmpHome, '.claude.json');
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2));

    execFileSync(process.execPath, [cliPath, 'connect', 'claude-code', '--config-dir', tmpHome]);
    const connected = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
    assert.ok(connected.mcpServers.existing);
    assert.ok(connected.mcpServers.linengdive);

    execFileSync(process.execPath, [cliPath, 'disconnect', 'claude-code', '--config-dir', tmpHome]);
    const disconnected = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
    assert.ok(disconnected.mcpServers.existing);
    assert.equal(disconnected.mcpServers.linengdive, undefined);

    // Codex TOML host test: preserve unrelated config
    const codexFile = path.join(tmpHome, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(codexFile, 'model = "gpt-5"\n');
    execFileSync(process.execPath, [cliPath, 'connect', 'codex', '--config-dir', tmpHome]);
    const tomlConnected = fs.readFileSync(codexFile, 'utf8');
    assert.match(tomlConnected, /model = "gpt-5"/);
    assert.match(tomlConnected, /\[mcp_servers\.linengdive\]/);

    execFileSync(process.execPath, [cliPath, 'disconnect', 'codex', '--config-dir', tmpHome]);
    const tomlDisconnected = fs.readFileSync(codexFile, 'utf8');
    assert.match(tomlDisconnected, /model = "gpt-5"/);
    assert.doesNotMatch(tomlDisconnected, /mcp_servers\.linengdive/);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
