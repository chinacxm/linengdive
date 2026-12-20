import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createDaemonController } from '../src/daemon.ts';
import { GravityDiveEngine } from '../src/engine.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { DesktopContext, NativeAdapter } from '../src/types.ts';
import type { UnixIPCClient } from '../src/ipc-client.ts';

test('DaemonController routes antigravity mode to agentapi handoff and handles emergency stop', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-daemon-'));
  const hudStates: Array<{ state: string; text: string }> = [];
  const handoffs: string[] = [];

  const mockContext: DesktopContext = {
    appName: 'Xcode',
    bundleId: 'com.apple.dt.Xcode',
    pid: 1,
    windowTitle: 'App.swift',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [],
    nodeCount: 5,
    extractDurationMs: 4,
  };

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => mockContext,
    captureFrame: async () => { throw new Error('unused'); },
    setBlacklist: async () => {},
    click: async () => {},
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async (state, text) => { hudStates.push({ state, text }); },
    resetAbort: async () => {},
  };

  const engine = new GravityDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir }, mockAdapter);
  const controller = createDaemonController(engine, mockAdapter as unknown as UnixIPCClient, {
    onAgentHandoff: async (prompt) => {
      handoffs.push(prompt);
      return { ok: true, detail: 'ok' };
    },
  });

  await controller.handleGoalSubmitted({ goal: 'Fix compile error', mode: 'antigravity' });
  assert.deepEqual(handoffs, ['Fix compile error']);
  assert.ok(hudStates.some((u) => u.text.includes('已唤醒 Antigravity')));

  controller.handleEmergencyStop('double_escape');
  assert.ok(hudStates.some((u) => u.state === 'stopped' && u.text.includes('double_escape')));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
