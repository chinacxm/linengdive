import type {
  DesktopAction,
  DesktopContext,
  LinengDiveConfig,
  SafetyDecision,
} from './types.ts';
import type { UnifiedModelProvider } from './provider.ts';

/**
 * Open-Skydive-inspired pluggable secondary AI Safety Decider (`--decider`).
 * - Never sends screenshots or raw pixels (pure text summary only).
 * - Never downgrades a deterministic `SafetyGuard` `deny` or `ask` verdict!
 *   It can ONLY escalate an `allow` verdict to `ask` or `deny` when it detects
 *   subtle semantic hazards that bypassed regex rules.
 */
export class SafetyDecider {
  private readonly config: LinengDiveConfig;
  private readonly provider?: UnifiedModelProvider;

  constructor(config: LinengDiveConfig, provider?: UnifiedModelProvider) {
    this.config = config;
    this.provider = provider;
  }

  isEnabled(): boolean {
    const mode = this.config.safetyDecider ?? 'off';
    return mode === 'ollama' || mode === 'provider';
  }

  async review(params: {
    baseDecision: SafetyDecision;
    context: DesktopContext;
    action: DesktopAction;
    goal: string;
    dryRun?: boolean;
  }): Promise<SafetyDecision> {
    const { baseDecision, context, action, goal, dryRun } = params;
    // Never run in dry-run, on non-mutating actions, or when deterministic guard already flagged ask/deny
    if (
      dryRun ||
      !this.isEnabled() ||
      baseDecision.decision !== 'allow' ||
      action.type === 'annotate' ||
      action.type === 'done'
    ) {
      return baseDecision;
    }

    const prompt = [
      'You are a strict desktop action safety classifier.',
      'Classify whether executing this UI action could cause irreversible data loss, external message publishing, financial payment, credential exposure, or security compromise.',
      `App: ${context.appName} (${context.bundleId}) | Window: ${context.windowTitle}`,
      `User Goal: ${goal}`,
      `Planned Action: type=${action.type} target="${action.targetLabel ?? ''}" text="${action.text ?? ''}" intent="${action.intent}"`,
      'Reply with ONLY raw JSON: {"decision":"allow|ask|deny","reason":"short explanation"}',
    ].join('\n');

    try {
      const verdict = await this.queryModel(prompt);
      if (verdict.decision === 'deny' || verdict.decision === 'ask') {
        return {
          decision: verdict.decision,
          reason: `[AI Decider] ${verdict.reason || 'Flagged potential semantic risk'}`,
          matchedRule: `ai_decider_${this.config.safetyDecider}`,
        };
      }
      return baseDecision;
    } catch {
      // If local Ollama/decider endpoint is unreachable, keep deterministic SafetyGuard verdict
      return baseDecision;
    }
  }

  private async queryModel(prompt: string): Promise<{ decision?: string; reason?: string }> {
    const mode = this.config.safetyDecider ?? 'off';
    if (mode === 'ollama') {
      const baseUrl = (this.config.safetyDeciderBaseUrl || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
      const model = this.config.safetyDeciderModel || 'qwen2.5:3b';
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!resp.ok) {
        throw new Error(`Ollama decider HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const raw = data.choices?.[0]?.message?.content ?? '{}';
      return this.parseJson(raw);
    }

    if (mode === 'provider' && this.provider && this.provider.isConfigured()) {
      // Reuse configured text model with empty node list for zero-pixel semantic safety review
      const res = await this.provider.planFromAX(
        `SAFETY_REVIEW_ONLY: If risky return {"type":"done","intent":"ASK: <reason>"}, else {"type":"done","intent":"ALLOW"}.\n${prompt}`,
        'SafetyDecider',
        [],
      );
      const intent = res.action.intent || '';
      if (/^DENY:/i.test(intent)) {
        return { decision: 'deny', reason: intent.replace(/^DENY:\s*/i, '') };
      }
      if (/^ASK:/i.test(intent)) {
        return { decision: 'ask', reason: intent.replace(/^ASK:\s*/i, '') };
      }
    }

    return { decision: 'allow' };
  }

  private parseJson(raw: string): { decision?: string; reason?: string } {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as { decision?: string; reason?: string };
    }
    return JSON.parse(cleaned) as { decision?: string; reason?: string };
  }
}
