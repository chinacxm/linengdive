import type { DesktopAction, DesktopContext, GravityDiveConfig, SafetyDecision } from './types.ts';

const HIGH_RISK_VERBS: Array<{ pattern: RegExp; rule: string }> = [
  { pattern: /\b(delete|remove|erase|trash|rm\s+-rf|uninstall|purge)\b/i, rule: 'destructive_delete' },
  { pattern: /(删除|移除|清空回收站|彻底删除|卸载)/, rule: 'destructive_delete_zh' },
  { pattern: /\b(send|publish|post|submit|tweet|reply all)\b/i, rule: 'external_send' },
  { pattern: /(发送|发布|提交|群发|回复全部)/, rule: 'external_send_zh' },
  { pattern: /\b(pay|purchase|checkout|transfer|wire|buy now|confirm payment)\b/i, rule: 'financial_action' },
  { pattern: /(支付|付款|转账|下单|结账|确认扣款)/, rule: 'financial_action_zh' },
  { pattern: /\b(password|passcode|api[_\s-]?key|secret|private key|token)\b/i, rule: 'sensitive_credential' },
  { pattern: /(密码|密钥|口令|验证码)/, rule: 'sensitive_credential_zh' },
];

export class SafetyGuard {
  private readonly config: GravityDiveConfig;

  constructor(config: GravityDiveConfig) {
    this.config = config;
  }

  evaluate(params: {
    context: DesktopContext;
    action: DesktopAction;
    goal?: string;
    dryRun?: boolean;
    budgetExceeded?: boolean;
  }): SafetyDecision {
    const { context, action, goal, dryRun, budgetExceeded } = params;

    // 1. OS-level app blacklist double check
    if (context.bundleId && this.config.appBlacklist.includes(context.bundleId)) {
      return {
        decision: 'deny',
        reason: `Blocked: application "${context.appName}" (${context.bundleId}) is in privacy blacklist.`,
        matchedRule: 'app_blacklist',
      };
    }

    // 2. Daily budget circuit breaker
    if (budgetExceeded && action.tier !== 'L0_DIRECT') {
      return {
        decision: 'deny',
        reason: `Blocked: daily API budget ($${this.config.dailyBudgetUsd.toFixed(2)}) reached.`,
        matchedRule: 'budget_breaker',
      };
    }

    // 3. Pure privacy mode blocks visual capture actions
    if (this.config.privacyMode === 'ax_only' && action.tier === 'L2_VISUAL_CU') {
      return {
        decision: 'deny',
        reason: 'Blocked: privacyMode is set to ax_only (screen pixels cannot leave device).',
        matchedRule: 'privacy_ax_only',
      };
    }

    // 4. High-risk verb & target confirmation gate (skipped in non-mutating dry-run preview)
    if (!dryRun && this.config.highRiskConfirm && action.type !== 'annotate' && action.type !== 'done') {
      const textToCheck = [
        goal ?? '',
        action.intent,
        action.targetLabel ?? '',
        action.text ?? '',
      ].join(' ');
      for (const item of HIGH_RISK_VERBS) {
        if (item.pattern.test(textToCheck)) {
          return {
            decision: 'ask',
            reason: `High-risk action requires user confirmation (${item.rule}): ${action.intent}`,
            matchedRule: item.rule,
          };
        }
      }
    }

    return { decision: 'allow', reason: 'Allowed by local safety guard.' };
  }
}
