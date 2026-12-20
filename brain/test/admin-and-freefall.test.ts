import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { AppNotesStore } from '../src/app-notes.ts';
import { startAdminServer } from '../src/admin-server.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { GravityDiveEngine } from '../src/engine.ts';
import type { DesktopContext, NativeAdapter, OverlayAnnotation } from '../src/types.ts';

test('AppNotesStore stores per-app notes scoped by appName or bundleId', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-notes-'));
  const store = new AppNotesStore(tmpDir);
  store.addNote('Mail', 'Sign emails with Best, Sam');
  assert.deepEqual(store.getForApp('Mail', 'com.apple.mail'), ['Sign emails with Best, Sam']);
  assert.deepEqual(store.getForApp('Safari', 'com.apple.Safari'), []);
  store.removeApp('Mail');
  assert.deepEqual(store.getForApp('Mail'), []);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Dry-Run + Demo mode highlights overlay without clicking', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-dryrun-'));
  const overlays: OverlayAnnotation[] = [];
  let clickCount = 0;

  const mockContext: DesktopContext = {
    appName: 'Safari',
    bundleId: 'com.apple.Safari',
    pid: 2,
    windowTitle: 'Example',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'ax_btn',
        role: 'AXButton',
        title: 'Submit Form',
        enabled: true,
        focused: false,
        frame: { x: 300, y: 400, width: 120, height: 36 },
        children: [],
      },
    ],
    nodeCount: 8,
    extractDurationMs: 6,
  };

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getPermissions: async () => ({ accessibility: true, screenRecording: true, microphone: true }),
    getContext: async () => mockContext,
    captureFrame: async () => { throw new Error('unused'); },
    setBlacklist: async () => {},
    click: async () => { clickCount += 1; },
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async (a) => { overlays.push(a); },
    updateHUD: async () => {},
    resetAbort: async () => {},
  };

  const engine = new GravityDiveEngine(
    { ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo', geminiApiKey: undefined },
    mockAdapter,
  );

  const res = await engine.executeGoalLoop('Scroll down', { mode: 'dry-run' });
  assert.equal(res.status, 'completed');
  assert.equal(clickCount, 0);
  assert.equal(overlays.length, 1);
  assert.match(overlays[0].label ?? '', /\[演练\]/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('AdminServer serves HTML UI and handles config, notes, and dry-run API calls', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-admin-'));
  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getPermissions: async () => ({ accessibility: true, screenRecording: false, microphone: true }),
    getContext: async () => ({
      appName: 'Finder',
      bundleId: 'com.apple.finder',
      pid: 3,
      windowTitle: 'Downloads',
      displayWidth: 1440,
      displayHeight: 900,
      axNodes: [],
      nodeCount: 5,
      extractDurationMs: 4,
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

  const engine = new GravityDiveEngine(
    { ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo', adminPort: 0 },
    mockAdapter,
  );
  const handle = await startAdminServer(engine, 0);

  try {
    const htmlResp = await fetch(`${handle.url}/`);
    assert.equal(htmlResp.status, 200);
    assert.match(await htmlResp.text(), /linengdive 本地后台配置中心/);

    const helpResp = await fetch(`${handle.url}/help`);
    assert.equal(helpResp.status, 200);
    assert.match(await helpResp.text(), /linengdive 使用帮助手册/);

    // P0 Security: reject mutating request without X-Linengdive-Token
    const unauthResp = await fetch(`${handle.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'demo' }),
    });
    assert.equal(unauthResp.status, 401);

    // P0 Security: reject cross-origin request
    const badOriginResp = await fetch(`${handle.url}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
        'X-Linengdive-Token': handle.sessionToken,
      },
      body: JSON.stringify({ provider: 'demo' }),
    });
    assert.equal(badOriginResp.status, 403);

    const authHeaders = {
      'Content-Type': 'application/json',
      'X-Linengdive-Token': handle.sessionToken,
    };

    const cfgResp = await fetch(`${handle.url}/api/config`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ language: 'en', provider: 'codex_cli', privacyMode: 'ax_only' }),
    });
    const cfgData = (await cfgResp.json()) as {
      config: { language: string; provider: string; privacyMode: string };
      cliAccounts: Array<{ id: string; installed: boolean }>;
    };
    assert.equal(cfgData.config.language, 'en');
    assert.equal(cfgData.config.provider, 'codex_cli');
    assert.equal(cfgData.config.privacyMode, 'ax_only');
    assert.ok(Array.isArray(cfgData.cliAccounts) && cfgData.cliAccounts.length === 4);

    const noteResp = await fetch(`${handle.url}/api/notes`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ appKey: 'Mail', note: 'Use Chinese' }),
    });
    const noteData = (await noteResp.json()) as { appNotes: Record<string, string[]> };
    assert.deepEqual(noteData.appNotes.Mail, ['Use Chinese']);
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
