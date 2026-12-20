import type { CostSummary, CostUsage, GroundingTier } from './types.ts';

// Conservative reference pricing (USD per 1M tokens) for local budget metering.
// Users should verify exact rates against their Google AI Studio / Vertex AI bill.
const TIER_RATES: Record<GroundingTier, { inputPerM: number; outputPerM: number }> = {
  L0_DIRECT: { inputPerM: 0, outputPerM: 0 },
  L1_AX_SEMANTIC: { inputPerM: 0.10, outputPerM: 0.40 },
  L2_VISUAL_CU: { inputPerM: 0.30, outputPerM: 1.20 },
  LIVE_VOICE: { inputPerM: 0.50, outputPerM: 2.00 },
};

export class CostTracker {
  private dailyBudgetUsd: number;
  private readonly entries: CostUsage[] = [];

  constructor(dailyBudgetUsd: number = 1.0) {
    this.dailyBudgetUsd = dailyBudgetUsd;
  }

  setDailyBudget(dailyBudgetUsd: number): void {
    if (Number.isFinite(dailyBudgetUsd) && dailyBudgetUsd > 0) {
      this.dailyBudgetUsd = dailyBudgetUsd;
    }
  }

  record(tier: GroundingTier, inputTokens: number, outputTokens: number): CostUsage {
    const rate = TIER_RATES[tier];
    const estimatedUsd =
      (Math.max(0, inputTokens) / 1_000_000) * rate.inputPerM +
      (Math.max(0, outputTokens) / 1_000_000) * rate.outputPerM;

    const usage: CostUsage = {
      tier,
      inputTokens: Math.max(0, inputTokens),
      outputTokens: Math.max(0, outputTokens),
      estimatedUsd,
      timestamp: new Date().toISOString(),
    };
    this.entries.push(usage);
    return usage;
  }

  getSummary(): CostSummary {
    const byTier: CostSummary['byTier'] = {
      L0_DIRECT: { calls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0 },
      L1_AX_SEMANTIC: { calls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0 },
      L2_VISUAL_CU: { calls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0 },
      LIVE_VOICE: { calls: 0, inputTokens: 0, outputTokens: 0, estimatedUsd: 0 },
    };

    let total = 0;
    for (const e of this.entries) {
      const bucket = byTier[e.tier];
      bucket.calls += 1;
      bucket.inputTokens += e.inputTokens;
      bucket.outputTokens += e.outputTokens;
      bucket.estimatedUsd += e.estimatedUsd;
      total += e.estimatedUsd;
    }

    return {
      totalEstimatedUsd: total,
      dailyBudgetUsd: this.dailyBudgetUsd,
      budgetExceeded: total >= this.dailyBudgetUsd,
      byTier,
    };
  }
}
