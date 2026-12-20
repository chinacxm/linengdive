import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHookPayload } from './pre-tool-safety.mjs';

test('pre-tool-safety allows benign UI navigation', () => {
  const res = evaluateHookPayload({
    toolCall: { name: 'desktop_execute_goal', args: { goal: 'Open Dark Mode in System Settings' } },
  });
  assert.equal(res.decision, 'allow');
});

test('pre-tool-safety forces ask on destructive and payment goals', () => {
  for (const goal of ['Delete all backups', '确认支付订单', 'Send email to everyone']) {
    const res = evaluateHookPayload({
      toolCall: { name: 'desktop_execute_goal', args: { goal } },
    });
    assert.equal(res.decision, 'force_ask', `Expected force_ask for "${goal}"`);
  }
});
