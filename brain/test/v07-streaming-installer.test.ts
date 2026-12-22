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
import { isLivePrivateAppAllowed } from '../src/daemon.ts';
import { LinengDiveEngine } from '../src/engine.ts';
import {
  LinuxNativeAdapter,
  isLoopbackHttpUrl,
  type LinuxCapabilities,
} from '../src/adapters/linux-adapter.ts';
import {
  StreamingLineDispatcher,
  parseActionLine,
  streamActionsFromTextChunks,
} from '../src/streaming-planner.ts';
import type { DesktopContext, NativeAdapter } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function makeSampleContext(): DesktopContext {
  return {
    appName: 'System Settings',
    bundleId: 'com.apple.systempreferences',
    pid: 2026,
    windowTitle: 'Appearance',
    windowFrame: { x: 0, y: 0, width: 1200, height: 800 },
    displayWidth: 1440,
    displayHeight: 900,
    extractDurationMs: 1.0,
    nodeCount: 2,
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
    ],
  };
}

test('StreamingLineDispatcher parses partial NDJSON chunks line-by-line immediately as newlines arrive', async () => {
  assert.equal(parseActionLine('```json'), null);
  assert.equal(parseActionLine('// comment'), null);
  assert.equal(parseActionLine('{"type":"unknown_verb"}'), null);

  const d = new StreamingLineDispatcher('L1_AX_SEMANTIC');
  assert.equal(d.push('{"type":"click","targetIndex":2,').length, 0);
  const emitted = d.push('"intent":"Click Dark Mode"}\n{"type":"scroll","deltaY":-120}\n{"type":"done"}');
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].type, 'click');
  assert.equal(emitted[0].targetIndex, 2);
  assert.equal(emitted[1].type, 'scroll');

  const flushed = d.flush();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].type, 'done');

  async function* chunks() {
    yield '{"type":"click","targetIndex":1}\n';
    yield '{"type":"done","intent":"Finished"}\n';
  }
  const collected = [];
  for await (const act of streamActionsFromTextChunks(chunks())) {
    collected.push(act);
  }
  assert.equal(collected.length, 2);
});

test('LinengDiveEngine.executeStreamingPlan executes line-by-line with #N snapping and halts immediately on risky line', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-v07-stream-'));
  const events: string[] = [];
  const adapter: NativeAdapter = {
    async ping() { return true; },
    async getContext() { return makeSampleContext(); },
    async captureFrame() { throw new Error('unused'); },
    async setBlacklist() {},
    async click(x, y) { events.push(`click:${x},${y}`); },
    async performBackgroundAction(p) {
      events.push(`bg:${p.nodeId}:${p.actionKind}`);
      return true;
    },
    async typeText() {},
    async scroll(dy) { events.push(`scroll:${dy}`); },
    async drawOverlay() {},
    async updateHUD() {},
    async resetAbort() {},
  };

  const engine = new LinengDiveEngine(
    { ...DEFAULT_CONFIG, dataDir, provider: 'demo', highRiskConfirm: true },
    adapter,
  );

  // 1. Multi-step NDJSON stream in background mode snaps #2 -> ax_2 with 0 physical clicks
  async function* benignStream() {
    yield '{"type":"click","targetIndex":2,"x":999,"y":999,"intent":"Invoke Dark Mode"}\n';
    yield '{"type":"scroll","deltaY":-180,"intent":"Scroll down"}\n';
    yield '{"type":"done","intent":"All done"}\n';
  }
  const okRes = await engine.executeStreamingPlan('Enable Dark Mode and scroll', benignStream(), {
    mode: 'background',
  });
  assert.equal(okRes.status, 'completed');
  assert.equal(okRes.totalSteps, 3);
  assert.equal(typeof okRes.firstActionMs, 'number');
  assert.deepEqual(events, ['bg:ax_2:click', 'scroll:-180']);

  // 2. Risky action mid-stream must halt immediately before executing subsequent lines!
  events.length = 0;
  async function* riskyStream() {
    yield '{"type":"scroll","deltaY":-120,"intent":"Scroll first"}\n';
    yield '{"type":"click","targetIndex":1,"intent":"Delete all production files"}\n';
    yield '{"type":"scroll","deltaY":-999,"intent":"Should never execute"}\n';
  }
  const halted = await engine.executeStreamingPlan('Scroll then clean', riskyStream(), { mode: 'act' });
  assert.equal(halted.status, 'needs_confirmation');
  assert.deepEqual(events, ['scroll:-120']);
});

test('LinuxNativeAdapter.listenOnce enforces strict loopback whisper URL and supports local whisper server + whisper-cli', async () => {
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:8178/inference'), true);
  assert.equal(isLoopbackHttpUrl('http://localhost:8178/v1/audio/transcriptions'), true);
  assert.equal(isLoopbackHttpUrl('http://[::1]:8178/inference'), true);
  assert.equal(isLoopbackHttpUrl('https://evil.example.com/upload'), false);
  assert.equal(isLoopbackHttpUrl('http://10.0.0.5:8178/inference'), false);

  const caps: LinuxCapabilities = {
    sessionType: 'x11',
    xdotool: '/usr/bin/xdotool',
    ydotool: null,
    wtype: null,
    xprop: null,
    grim: null,
    scrot: null,
    maim: null,
    importBin: null,
    gnomeScreenshot: null,
    zenity: null,
    kdialog: null,
    notifySend: null,
    wlCopy: null,
    xclip: null,
    python3: null,
    secretTool: null,
    audioRecord: '/usr/bin/arecord',
    whisperCli: '/usr/local/bin/whisper-cli',
  };

  // Start mock loopback whisper server
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: '  打开 日历  ' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;

  const prevUrl = process.env.LINENGDIVE_WHISPER_URL;
  try {
    // 1. Reject non-loopback URL fail-closed
    process.env.LINENGDIVE_WHISPER_URL = 'https://remote-stt.example.com/transcribe';
    const adapter = new LinuxNativeAdapter(
      { appBlacklist: [], language: 'zh' },
      {
        caps,
        runner: async (bin, args) => {
          if (bin.endsWith('arecord')) {
            const wavPath = args[args.length - 1];
            fs.writeFileSync(wavPath, Buffer.alloc(128, 1));
            return { stdout: '', stderr: '' };
          }
          if (bin.endsWith('whisper-cli')) {
            return { stdout: '[00:00.000] \nScroll down\n', stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
      },
    );
    const rejected = await adapter.listenOnce({ timeoutSec: 3, language: 'zh' });
    assert.equal(rejected.ok, false);
    assert.match(rejected.detail ?? '', /loopback/);

    // 2. Loopback whisper-server succeeds and stays on-device
    process.env.LINENGDIVE_WHISPER_URL = `http://127.0.0.1:${port}/inference`;
    const fromServer = await adapter.listenOnce({ timeoutSec: 3, language: 'zh' });
    assert.equal(fromServer.ok, true);
    assert.equal(fromServer.onDevice, true);
    assert.equal(fromServer.transcript, '打开 日历');

    // 3. Fallback to local whisper-cli when LINENGDIVE_WHISPER_URL is unset
    delete process.env.LINENGDIVE_WHISPER_URL;
    const fromCli = await adapter.listenOnce({ timeoutSec: 3, language: 'en' });
    assert.equal(fromCli.ok, true);
    assert.equal(fromCli.transcript, 'Scroll down');
  } finally {
    if (prevUrl !== undefined) process.env.LINENGDIVE_WHISPER_URL = prevUrl;
    else delete process.env.LINENGDIVE_WHISPER_URL;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Live Private Mode filter and AdminServer livePrivateApp persistence work cleanly', async () => {
  assert.equal(isLivePrivateAppAllowed({ appName: 'Safari', bundleId: 'com.apple.Safari' }, ''), true);
  assert.equal(isLivePrivateAppAllowed({ appName: 'Safari', bundleId: 'com.apple.Safari' }, 'Safari'), true);
  assert.equal(isLivePrivateAppAllowed({ appName: 'Safari', bundleId: 'com.apple.Safari' }, 'com.apple.safari'), true);
  assert.equal(isLivePrivateAppAllowed({ appName: 'Mail', bundleId: 'com.apple.mail' }, 'Safari'), false);
  assert.equal(isLivePrivateAppAllowed(null, 'Safari'), false);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-v07-admin-'));
  const adapter: NativeAdapter = {
    async ping() { return true; },
    async getContext() { return makeSampleContext(); },
    async captureFrame() { throw new Error('unused'); },
    async setBlacklist() {},
    async click() {},
    async typeText() {},
    async scroll() {},
    async drawOverlay() {},
    async updateHUD() {},
    async resetAbort() {},
  };
  const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir, provider: 'demo' }, adapter);
  const admin = await startAdminServer(engine, 0, { sessionToken: 'v07_token' });
  try {
    const updated = await fetch(`${admin.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Linengdive-Token': 'v07_token' },
      body: JSON.stringify({ livePrivateApp: 'Safari' }),
    }).then((r) => r.json());
    assert.equal(updated.config.livePrivateApp, 'Safari');
  } finally {
    await admin.close();
  }
});

test('One-line installer scripts, governance docs, and llms.txt exist and install.sh --dry-run succeeds', () => {
  for (const rel of ['scripts/install.sh', 'scripts/install.ps1', 'SECURITY.md', 'CONTRIBUTING.md', 'llms.txt', 'docs/assets/linengdive-demo.svg']) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Missing required v0.7.0 asset: ${rel}`);
  }
  if (process.platform !== 'win32') {
    const out = execFileSync('bash', [path.join(REPO_ROOT, 'scripts/install.sh'), '--dry-run', '--version', 'v0.7.0'], {
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.version, '0.7.0');
    assert.match(parsed.checksumUrl, /SHA256SUMS$/);
  }
});
