import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { CostTracker } from '../src/cost-tracker.ts';
import { FrameDiffDetector } from '../src/frame-diff.ts';
import { SkillRecorder } from '../src/recorder.ts';
import { LinengDiveEngine, mapFrameCoordToScreen } from '../src/engine.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { DesktopContext, NativeAdapter, OverlayAnnotation } from '../src/types.ts';

test('CostTracker meters tiers, trips budgetExceeded, and supports live setDailyBudget hot-update', () => {
  const tracker = new CostTracker(0.001);
  tracker.record('L1_AX_SEMANTIC', 1000, 200);
  assert.equal(tracker.getSummary().budgetExceeded, false);
  tracker.record('L2_VISUAL_CU', 5000, 1000);
  assert.equal(tracker.getSummary().budgetExceeded, true);
  tracker.setDailyBudget(5.0);
  assert.equal(tracker.getSummary().budgetExceeded, false);
  assert.equal(tracker.getSummary().dailyBudgetUsd, 5.0);
  assert.equal(tracker.getSummary().byTier.L2_VISUAL_CU.calls, 1);
});

test('mapFrameCoordToScreen rescales downsampled full-screen and active-window coordinates', () => {
  const full = mapFrameCoordToScreen(
    640,
    400,
    { width: 1280, height: 800 },
    { displayWidth: 1440, displayHeight: 900 },
    false,
  );
  assert.deepEqual(full, { x: 720, y: 450 });

  const win = mapFrameCoordToScreen(
    100,
    50,
    { width: 400, height: 200, sourceRect: { x: 200, y: 100, width: 800, height: 400 } },
    { displayWidth: 1440, displayHeight: 900 },
    true,
  );
  assert.deepEqual(win, { x: 400, y: 200 });
});

test('FrameDiffDetector detects static vs changed frames', () => {
  const diff = new FrameDiffDetector();
  assert.deepEqual(diff.check('aaa'), { changed: true, unchangedStreak: 0 });
  assert.deepEqual(diff.check('aaa'), { changed: false, unchangedStreak: 1 });
  assert.deepEqual(diff.check('bbb'), { changed: true, unchangedStreak: 0 });
});

test('SkillRecorder compiles parameterized skill and markdown', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-skill-'));
  const recorder = new SkillRecorder(tmpDir);
  recorder.startRecording('Finder', 'com.apple.finder');
  recorder.recordEvent({
    role: 'AXTextField',
    title: 'Search',
    actionType: 'type',
    text: 'report.csv',
    x: 400,
    y: 100,
    displayWidth: 1440,
    displayHeight: 900,
  });
  const skill = recorder.stopAndCompile('Export CSV', 'Search and export report');
  assert.equal(skill.steps.length, 1);
  assert.deepEqual(skill.parameters, ['input_1']);
  assert.ok(recorder.getSkill(skill.id));
  const md = recorder.exportSkillMarkdown(skill);
  assert.match(md, /Export CSV/);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('LinengDiveEngine executes AX guide mode and respects emergency abort', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-engine-'));
  const overlays: OverlayAnnotation[] = [];
  const clicks: Array<{ x: number; y: number }> = [];

  const mockContext: DesktopContext = {
    appName: 'System Settings',
    bundleId: 'com.apple.systempreferences',
    pid: 1,
    windowTitle: 'Appearance',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'ax_dark',
        role: 'AXButton',
        title: 'Dark Mode',
        enabled: true,
        focused: false,
        frame: { x: 100, y: 200, width: 80, height: 30 },
        children: [],
      },
      {
        id: 'ax_del_dark',
        role: 'AXButton',
        title: 'Delete Dark Mode',
        enabled: true,
        focused: false,
        frame: { x: 200, y: 200, width: 110, height: 30 },
        children: [],
      },
    ],
    nodeCount: 10,
    extractDurationMs: 5,
  };

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => mockContext,
    captureFrame: async () => { throw new Error('Should not capture in L1'); },
    setBlacklist: async () => {},
    click: async (x, y) => { clicks.push({ x, y }); },
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async (a) => { overlays.push(a); },
    updateHUD: async () => {},
    resetAbort: async () => {},
  };

  const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir }, mockAdapter);
  const guideRes = await engine.executeGoal('Dark Mode', { mode: 'guide' });
  assert.equal(guideRes.status, 'completed');
  assert.equal(guideRes.tierUsed, 'L1_AX_SEMANTIC');
  assert.equal(overlays.length, 1);
  assert.equal(clicks.length, 0);

  const actRes = await engine.executeGoal('Dark Mode', { mode: 'act' });
  assert.equal(actRes.status, 'completed');
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].x, 140);
  assert.equal(clicks[0].y, 215);

  const deleteRes = await engine.executeGoal('Delete Dark Mode', { mode: 'act' });
  assert.equal(deleteRes.status, 'needs_confirmation');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('LinengDiveEngine.executeGoalLoop escalates L1 -> L2 when UI state does not change', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-loop-'));
  const hudUpdates: Array<{ state: string; text: string }> = [];

  const staticContext: DesktopContext = {
    appName: 'System Settings',
    bundleId: 'com.apple.systempreferences',
    pid: 1,
    windowTitle: 'Appearance',
    displayWidth: 1440,
    displayHeight: 900,
    axNodes: [
      {
        id: 'ax_dark',
        role: 'AXButton',
        title: 'Dark Mode',
        enabled: true,
        focused: false,
        frame: { x: 100, y: 200, width: 80, height: 30 },
        children: [],
      },
      {
        id: 'ax_del_dark',
        role: 'AXButton',
        title: 'Delete Dark Mode',
        enabled: true,
        focused: false,
        frame: { x: 200, y: 200, width: 110, height: 30 },
        children: [],
      },
    ],
    nodeCount: 10,
    extractDurationMs: 5,
  };

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => staticContext,
    captureFrame: async () => {
      throw new Error('capture_not_configured');
    },
    setBlacklist: async () => {},
    click: async () => {},
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async (state, text) => { hudUpdates.push({ state, text }); },
    resetAbort: async () => {},
  };

  const engine = new LinengDiveEngine(
    { ...DEFAULT_CONFIG, dataDir: tmpDir, geminiApiKey: undefined },
    mockAdapter,
  );
  const loopRes = await engine.executeGoalLoop('Dark Mode', {
    mode: 'act',
    maxSteps: 3,
    maxRetriesPerStep: 1,
    settleDelayMs: 1,
  });

  // Step 1 succeeds on L1 click, sees unchanged UI, escalates to L2 (which errors without GEMINI_API_KEY)
  assert.equal(loopRes.escalations, 1);
  assert.equal(loopRes.totalSteps, 2);
  assert.equal(loopRes.status, 'error');
  assert.ok(hudUpdates.some((u) => u.text.includes('L2 视觉自愈')));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('LinengDiveEngine.executeGoalLoop completes immediately when UI state progresses', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-progress-'));
  let clicked = false;

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => ({
      appName: 'System Settings',
      bundleId: 'com.apple.systempreferences',
      pid: 1,
      windowTitle: clicked ? 'Dark Mode Enabled' : 'Appearance',
      displayWidth: 1440,
      displayHeight: 900,
      axNodes: [
        {
          id: 'ax_dark',
          role: 'AXButton',
          title: 'Dark Mode',
          enabled: true,
          focused: false,
          frame: { x: 100, y: 200, width: 80, height: 30 },
          children: [],
        },
      ],
      nodeCount: 10,
      extractDurationMs: 5,
    }),
    captureFrame: async () => { throw new Error('Should not escalate'); },
    setBlacklist: async () => {},
    click: async () => { clicked = true; },
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async () => {},
    resetAbort: async () => {},
  };

  const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir }, mockAdapter);
  const loopRes = await engine.executeGoalLoop('Dark Mode', {
    mode: 'act',
    maxSteps: 3,
    settleDelayMs: 1,
  });

  assert.equal(loopRes.status, 'completed');
  assert.equal(loopRes.totalSteps, 1);
  assert.equal(loopRes.escalations, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('LinengDiveEngine.executeGoalLoop runs true multi-step LLM workflow until model returns done', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-multistep-'));
  let screenStage = 0;

  const mockAdapter: NativeAdapter = {
    ping: async () => true,
    getContext: async () => ({
      appName: 'System Settings',
      bundleId: 'com.apple.systempreferences',
      pid: 1,
      windowTitle: `Stage ${screenStage}`,
      displayWidth: 1440,
      displayHeight: 900,
      axNodes: [
        {
          id: `ax_s${screenStage}`,
          role: 'AXButton',
          title: `Button ${screenStage}`,
          enabled: true,
          focused: false,
          frame: { x: 100, y: 100, width: 80, height: 30 },
          children: [],
        },
      ],
      nodeCount: 10,
      extractDurationMs: 4,
    }),
    captureFrame: async () => { throw new Error('unused'); },
    setBlacklist: async () => {},
    click: async () => { screenStage += 1; },
    typeText: async () => {},
    scroll: async () => {},
    drawOverlay: async () => {},
    updateHUD: async () => {},
    resetAbort: async () => {},
  };

  const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo' }, mockAdapter);
  let callNum = 0;
  engine.provider.planFromAX = async (_goal, _app, _nodes, _notes, history) => {
    callNum += 1;
    if (callNum === 1) {
      return {
        action: { type: 'click', tier: 'L1_AX_SEMANTIC', x: 140, y: 115, intent: 'Open Appearance', confidence: 0.9 },
        inputTokens: 100,
        outputTokens: 20,
      };
    }
    if (callNum === 2) {
      assert.deepEqual(history, ['Open Appearance']);
      return {
        action: { type: 'click', tier: 'L1_AX_SEMANTIC', x: 140, y: 115, intent: 'Select Dark Theme', confidence: 0.9 },
        inputTokens: 100,
        outputTokens: 20,
      };
    }
    assert.deepEqual(history, ['Open Appearance', 'Select Dark Theme']);
    return {
      action: { type: 'done', tier: 'L1_AX_SEMANTIC', intent: 'Dark mode enabled', confidence: 0.99 },
      inputTokens: 80,
      outputTokens: 15,
    };
  };

  const loopRes = await engine.executeGoalLoop('Enable multi-step appearance settings', {
    mode: 'act',
    maxSteps: 5,
    settleDelayMs: 1,
  });

  assert.equal(loopRes.status, 'completed');
  assert.equal(loopRes.totalSteps, 3);
  assert.equal(screenStage, 2);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
