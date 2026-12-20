import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const HIGH_RISK_PATTERNS = [
  { re: /\b(delete|remove|erase|trash|rm\s+-rf|uninstall|purge)\b/i, rule: 'destructive_delete' },
  { re: /(删除|移除|清空回收站|彻底删除|卸载)/, rule: 'destructive_delete_zh' },
  { re: /\b(send|publish|post|submit|tweet|reply all)\b/i, rule: 'external_send' },
  { re: /(发送|发布|提交|群发|回复全部)/, rule: 'external_send_zh' },
  { re: /\b(pay|purchase|checkout|transfer|wire|buy now|confirm payment)\b/i, rule: 'financial_action' },
  { re: /(支付|付款|转账|下单|结账|确认扣款)/, rule: 'financial_action_zh' },
  { re: /\b(password|passcode|api[_\s-]?key|secret|private key)\b/i, rule: 'sensitive_credential' },
  { re: /(密码|密钥|口令|验证码)/, rule: 'sensitive_credential_zh' },
];

export function evaluateHookPayload(payload) {
  const args = payload?.toolCall?.args ?? {};
  const text = JSON.stringify(args);

  for (const item of HIGH_RISK_PATTERNS) {
    if (item.re.test(text)) {
      return {
        decision: 'force_ask',
        reason: `GravityDive safety gate flagged high-risk desktop action (${item.rule}). Confirm before executing.`,
      };
    }
  }
  return {
    decision: 'allow',
    reason: 'GravityDive safety gate passed.',
  };
}

// Run as CLI hook when executed directly (stdin JSON -> stdout JSON)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    const payload = raw ? JSON.parse(raw) : {};
    const result = evaluateHookPayload(payload);
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        decision: 'ask',
        reason: `GravityDive hook parse error: ${err instanceof Error ? err.message : String(err)}`,
      }) + '\n',
    );
  }
}
