import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridRouter, findBestAXNode } from '../src/router.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { DesktopContext } from '../src/types.ts';

const richContext: DesktopContext = {
  appName: 'System Settings',
  bundleId: 'com.apple.systempreferences',
  pid: 456,
  windowTitle: 'Appearance',
  displayWidth: 1440,
  displayHeight: 900,
  axNodes: [
    {
      id: 'ax_1',
      role: 'AXWindow',
      title: 'Appearance',
      enabled: true,
      focused: true,
      frame: { x: 0, y: 0, width: 800, height: 600 },
      children: [
        {
          id: 'ax_2',
          role: 'AXButton',
          title: 'Dark Mode',
          enabled: true,
          focused: false,
          frame: { x: 200, y: 120, width: 100, height: 32 },
          children: [],
        },
      ],
    },
  ],
  nodeCount: 12,
  extractDurationMs: 18,
};

test('HybridRouter sends engineering goals to L0_DIRECT', () => {
  const router = new HybridRouter(DEFAULT_CONFIG);
  const decision = router.selectTier({ goal: 'run tests and refactor auth module', context: richContext });
  assert.equal(decision.tier, 'L0_DIRECT');
});

test('HybridRouter prefers L1_AX_SEMANTIC when AX tree is rich', () => {
  const router = new HybridRouter(DEFAULT_CONFIG);
  const decision = router.selectTier({ goal: 'Click Dark Mode', context: richContext });
  assert.equal(decision.tier, 'L1_AX_SEMANTIC');
});

test('HybridRouter escalates to L2_VISUAL_CU for canvas apps or sparse AX tree', () => {
  const router = new HybridRouter(DEFAULT_CONFIG);
  const figma = { ...richContext, appName: 'Figma', bundleId: 'com.figma.Desktop' };
  assert.equal(router.selectTier({ goal: 'Select frame', context: figma }).tier, 'L2_VISUAL_CU');
  const sparse = { ...richContext, nodeCount: 1 };
  assert.equal(router.selectTier({ goal: 'Select button', context: sparse }).tier, 'L2_VISUAL_CU');
});

test('findBestAXNode matches exact and partial button titles', () => {
  const match = findBestAXNode(richContext.axNodes, 'Dark Mode');
  assert.ok(match);
  assert.equal(match.id, 'ax_2');
});
