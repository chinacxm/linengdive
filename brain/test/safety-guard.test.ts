import test from 'node:test';
import assert from 'node:assert/strict';
import { SafetyGuard } from '../src/safety-guard.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { DesktopContext } from '../src/types.ts';

const baseContext: DesktopContext = {
  appName: 'Finder',
  bundleId: 'com.apple.finder',
  pid: 123,
  windowTitle: 'Downloads',
  displayWidth: 1440,
  displayHeight: 900,
  axNodes: [],
  nodeCount: 10,
  extractDurationMs: 12,
};

test('SafetyGuard blocks blacklisted privacy apps', () => {
  const guard = new SafetyGuard(DEFAULT_CONFIG);
  const res = guard.evaluate({
    context: { ...baseContext, appName: '1Password', bundleId: 'com.1password.1password' },
    action: { type: 'click', tier: 'L1_AX_SEMANTIC', intent: 'Click Copy', confidence: 0.9 },
  });
  assert.equal(res.decision, 'deny');
  assert.equal(res.matchedRule, 'app_blacklist');
});

test('SafetyGuard asks confirmation on destructive delete / send / pay verbs', () => {
  const guard = new SafetyGuard(DEFAULT_CONFIG);
  for (const intent of ['Delete selected files', '发送邮件给全部同事', 'Confirm payment of $99']) {
    const res = guard.evaluate({
      context: baseContext,
      action: { type: 'click', tier: 'L1_AX_SEMANTIC', intent, confidence: 0.9 },
    });
    assert.equal(res.decision, 'ask', `Expected ask for "${intent}"`);
  }
});

test('SafetyGuard blocks L2 visual capture in ax_only privacy mode', () => {
  const guard = new SafetyGuard({ ...DEFAULT_CONFIG, privacyMode: 'ax_only' });
  const res = guard.evaluate({
    context: baseContext,
    action: { type: 'click', tier: 'L2_VISUAL_CU', intent: 'Open tab', confidence: 0.8 },
  });
  assert.equal(res.decision, 'deny');
  assert.equal(res.matchedRule, 'privacy_ax_only');
});

test('SafetyGuard enforces daily budget circuit breaker', () => {
  const guard = new SafetyGuard(DEFAULT_CONFIG);
  const res = guard.evaluate({
    context: baseContext,
    action: { type: 'click', tier: 'L1_AX_SEMANTIC', intent: 'Open settings', confidence: 0.9 },
    budgetExceeded: true,
  });
  assert.equal(res.decision, 'deny');
  assert.equal(res.matchedRule, 'budget_breaker');
});
