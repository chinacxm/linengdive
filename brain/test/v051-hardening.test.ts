import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAdminServer } from '../src/admin-server.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { CostTracker, resolveModelRate } from '../src/cost-tracker.ts';
import { LinengDiveEngine } from '../src/engine.ts';
import { LinuxNativeAdapter, type LinuxCapabilities } from '../src/adapters/linux-adapter.ts';
import { PersistentPowerShellSession } from '../src/adapters/windows-adapter.ts';
import { UnifiedModelProvider } from '../src/provider.ts';
import type { NativeAdapter } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

test('Plugin sidecar & mcp_config are cross-platform (node launcher, no hardcoded /tmp socket)', () => {
  const sidecar = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'sidecars', 'desktop-daemon', 'sidecar.json'), 'utf8'),
  ) as { command: string; args: string[]; env?: Record<string, string> };
  assert.equal(sidecar.command, 'node');
  assert.ok(sidecar.args[0].endsWith('run-daemon.mjs'));
  assert.equal(sidecar.env?.LINENGDIVE_SOCKET, undefined);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'plugin', 'scripts', 'run-daemon.mjs')), true);

  const mcpCfg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'mcp_config.json'), 'utf8'),
  ) as { mcpServers: { desktop: { env?: Record<string, string> } } };
  assert.equal(mcpCfg.mcpServers.desktop.env?.LINENGDIVE_SOCKET, undefined);

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
    engines: { node: string };
  };
  assert.equal(pkg.engines.node, '>=22.6.0');
  assert.ok(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8')));
});

test('CostTracker uses model-aware rates for Claude Haiku/Sonnet/Opus, GPT-4o, and Gemini', () => {
  assert.deepEqual(resolveModelRate('L1_AX_SEMANTIC', 'claude-haiku-4-5'), { inputPerM: 1.0, outputPerM: 5.0 });
  assert.deepEqual(resolveModelRate('L2_VISUAL_CU', 'claude-sonnet-4-6'), { inputPerM: 3.0, outputPerM: 15.0 });
  assert.deepEqual(resolveModelRate('L2_VISUAL_CU', 'claude-opus-4-6'), { inputPerM: 5.0, outputPerM: 25.0 });
  assert.deepEqual(resolveModelRate('L1_AX_SEMANTIC', 'gpt-4o-mini'), { inputPerM: 0.15, outputPerM: 0.60 });

  const tracker = new CostTracker(1.0);
  // 100k input + 10k output on claude-sonnet-4-6 = 0.30 + 0.15 = $0.45
  const usage = tracker.record('L2_VISUAL_CU', 100_000, 10_000, 'claude-sonnet-4-6');
  assert.ok(Math.abs(usage.estimatedUsd - 0.45) < 1e-9);
});

test('Multi-slot provider API keys stay isolated across Gemini, Anthropic, and OpenAI-Compat', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-slots-'));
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

  // Ensure a Gemini key does NOT falsely satisfy Anthropic provider configuration
  const anthropicWithoutKey = new UnifiedModelProvider({
    ...DEFAULT_CONFIG,
    provider: 'anthropic',
    geminiApiKey: 'AIzaSyFakeGeminiKey123456',
    anthropicApiKey: undefined,
  });
  if (!process.env.ANTHROPIC_API_KEY) {
    assert.equal(anthropicWithoutKey.isConfigured(), false);
  }

  const engine = new LinengDiveEngine(
    {
      ...DEFAULT_CONFIG,
      dataDir: tmpDir,
      provider: 'gemini',
      geminiApiKey: 'AIzaSyGeminiSlotKey',
      anthropicApiKey: undefined,
      openaiCompatApiKey: undefined,
      adminPort: 0,
    },
    mockAdapter,
  );
  const handle = await startAdminServer(engine, 0);
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Linengdive-Token': handle.sessionToken };
    // Save Anthropic key while switching to anthropic -> must NOT overwrite engine.config.geminiApiKey!
    const resp = await fetch(`${handle.url}/api/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ provider: 'anthropic', geminiApiKey: 'sk-ant-api03-isolated-claude-key' }),
    });
    assert.equal(resp.status, 200);
    assert.equal(engine.config.anthropicApiKey, 'sk-ant-api03-isolated-claude-key');
    assert.equal(engine.config.geminiApiKey, 'AIzaSyGeminiSlotKey');
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LinuxNativeAdapter uses wl-copy/xclip clipboard paste for CJK text and ydotool wheel scroll on Wayland', async () => {
  const waylandCaps: LinuxCapabilities = {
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
    zenity: null,
    kdialog: null,
    notifySend: null,
    wlCopy: '/usr/bin/wl-copy',
    xclip: null,
    python3: null,
    secretTool: null,
    audioRecord: null,
  };

  const calls: Array<{ bin: string; args: string[]; input?: string }> = [];
  const wayland = new LinuxNativeAdapter(
    { appBlacklist: [], language: 'zh' },
    {
      caps: waylandCaps,
      runner: async (bin, args, opts) => {
        calls.push({ bin: path.basename(bin), args, input: opts?.input });
        return { stdout: '', stderr: '' };
      },
    },
  );

  await wayland.typeText('你好 Wayland');
  assert.equal(calls[0].bin, 'wl-copy');
  assert.equal(calls[0].input, '你好 Wayland');
  assert.equal(calls[1].bin, 'wtype');
  assert.deepEqual(calls[1].args, ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl']);

  await wayland.scroll(-120, 40);
  const wheelCall = calls.find((c) => c.bin === 'ydotool' && c.args.includes('--wheel'));
  assert.ok(wheelCall);

  // X11 CJK clipboard paste via xclip + xdotool key ctrl+v
  const x11Calls: Array<{ bin: string; args: string[]; input?: string }> = [];
  const x11 = new LinuxNativeAdapter(
    { appBlacklist: [], language: 'zh' },
    {
      caps: { ...waylandCaps, sessionType: 'x11', xdotool: '/usr/bin/xdotool', xclip: '/usr/bin/xclip', wlCopy: null },
      runner: async (bin, args, opts) => {
        x11Calls.push({ bin: path.basename(bin), args, input: opts?.input });
        return { stdout: '', stderr: '' };
      },
    },
  );
  await x11.typeText('中文输入测试');
  assert.equal(x11Calls[0].bin, 'xclip');
  assert.equal(x11Calls[0].input, '中文输入测试');
  assert.deepEqual(x11Calls[1].args, ['key', '--clearmodifiers', 'ctrl+v']);
});

test('PersistentPowerShellSession reuses a single warm worker process across multiple commands', async () => {
  const mockWorker = `
    const readline = require('node:readline');
    let n = 0;
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      n += 1;
      const req = JSON.parse(line);
      const code = Buffer.from(req.scriptB64, 'base64').toString('utf8');
      const out = 'turn=' + n + ':' + code + ':' + (req.env.TEST_VAR || '');
      process.stdout.write(JSON.stringify({ ok: true, outB64: Buffer.from(out, 'utf8').toString('base64') }) + '\\n');
    });
  `;
  const session = new PersistentPowerShellSession({
    binary: process.execPath,
    args: ['-e', mockWorker],
  });
  try {
    const r1 = await session.exec('Get-Window', { env: { TEST_VAR: 'A' } });
    const r2 = await session.exec('Invoke-Click', { env: { TEST_VAR: 'B' } });
    const r3 = await session.exec('Capture-Screen', { env: { TEST_VAR: 'C' } });
    assert.equal(r1, 'turn=1:Get-Window:A');
    assert.equal(r2, 'turn=2:Invoke-Click:B');
    assert.equal(r3, 'turn=3:Capture-Screen:C');
    assert.equal(session.getSpawnCount(), 1);
  } finally {
    session.close();
  }
});

test('PersistentPowerShellSession unrefs idle worker so short-lived Node processes exit without hanging', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const probe = `
    import { PersistentPowerShellSession } from './brain/src/adapters/windows-adapter.ts';
    const worker = "const rl=require('node:readline').createInterface({input:process.stdin}); rl.on('line',()=>process.stdout.write(JSON.stringify({ok:true,outB64:Buffer.from('OK').toString('base64')})+'\\\\n'));";
    const s = new PersistentPowerShellSession({ binary: process.execPath, args: ['-e', worker] });
    const res = await s.exec('ping');
    if (res !== 'OK') process.exit(2);
    // Intentionally omit s.close() to verify idle unref lets Node exit immediately
  `;
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '-e', probe],
    { cwd: REPO_ROOT, timeout: 4000 },
  );
  assert.equal(stdout.trim(), '');
});
