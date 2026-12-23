import fs from 'node:fs';
import path from 'node:path';
import type { CostSummary, CostUsage, GroundingTier } from './types.ts';

export interface TokenRate {
  inputPerM: number;
  outputPerM: number;
}

// Conservative default tier rates (USD per 1M tokens) when model name is unspecified.
const TIER_RATES: Record<GroundingTier, TokenRate> = {
  L0_DIRECT: { inputPerM: 0, outputPerM: 0 },
  L1_AX_SEMANTIC: { inputPerM: 0.10, outputPerM: 0.40 },
  L2_VISUAL_CU: { inputPerM: 0.30, outputPerM: 1.20 },
  LIVE_VOICE: { inputPerM: 0.50, outputPerM: 2.00 },
};

// Model-specific reference rates (USD per 1M input / output tokens) for accurate budget circuit-breaking.
const MODEL_RATES: Array<{ match: RegExp; rate: TokenRate }> = [
  { match: /^(claude-opus|opus$)/i, rate: { inputPerM: 5.00, outputPerM: 25.00 } },
  { match: /^(claude-sonnet|claude-3-[57]-sonnet|sonnet$)/i, rate: { inputPerM: 3.00, outputPerM: 15.00 } },
  { match: /^(claude-haiku|claude-3-5-haiku|haiku$)/i, rate: { inputPerM: 1.00, outputPerM: 5.00 } },
  { match: /gemini-.*flash-lite/i, rate: { inputPerM: 0.10, outputPerM: 0.40 } },
  { match: /gemini-.*pro/i, rate: { inputPerM: 1.25, outputPerM: 10.00 } },
  { match: /gemini-.*flash/i, rate: { inputPerM: 0.30, outputPerM: 1.20 } },
  { match: /gpt-4(\.1|o)?-mini/i, rate: { inputPerM: 0.15, outputPerM: 0.60 } },
  { match: /^gpt-(4o|4\.1|5)/i, rate: { inputPerM: 2.50, outputPerM: 10.00 } },
  { match: /deepseek/i, rate: { inputPerM: 0.27, outputPerM: 1.10 } },
];

export function resolveModelRate(tier: GroundingTier, modelName?: string): TokenRate {
  if (tier === 'L0_DIRECT') return TIER_RATES.L0_DIRECT;
  const trimmed = modelName?.trim();
  if (trimmed) {
    for (const entry of MODEL_RATES) {
      if (entry.match.test(trimmed)) {
        return entry.rate;
      }
    }
  }
  return TIER_RATES[tier];
}

function todayDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class CostTracker {
  private dailyBudgetUsd: number;
  private readonly persistPath?: string;
  private dateKey: string;
  private entries: CostUsage[] = [];

  constructor(dailyBudgetUsd: number = 1.0, opts: { dataDir?: string } = {}) {
    this.dailyBudgetUsd = dailyBudgetUsd;
    this.dateKey = todayDateKey();
    if (opts.dataDir) {
      fs.mkdirSync(opts.dataDir, { recursive: true });
      this.persistPath = path.join(opts.dataDir, 'cost-daily.json');
      this.loadFromDisk();
    }
  }

  private ensureTodayAndLoad(): void {
    const today = todayDateKey();
    if (this.dateKey !== today) {
      this.dateKey = today;
      this.entries = [];
    }
    if (this.persistPath) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf8')) as {
        date?: string;
        entries?: CostUsage[];
      };
      const today = todayDateKey();
      if (parsed.date === today && Array.isArray(parsed.entries)) {
        this.dateKey = today;
        this.entries = parsed.entries;
      } else {
        this.dateKey = today;
        this.entries = [];
      }
    } catch {
      // keep in-memory state if disk file is temporarily unreadable
    }
  }

  private saveToDisk(): void {
    if (!this.persistPath) return;
    try {
      fs.writeFileSync(
        this.persistPath,
        JSON.stringify({ date: this.dateKey, entries: this.entries }),
        { encoding: 'utf8', mode: 0o600 },
      );
    } catch {
      // best-effort persistence
    }
  }

  setDailyBudget(dailyBudgetUsd: number): void {
    if (Number.isFinite(dailyBudgetUsd) && dailyBudgetUsd > 0) {
      this.dailyBudgetUsd = dailyBudgetUsd;
    }
  }

  record(tier: GroundingTier, inputTokens: number, outputTokens: number, modelName?: string): CostUsage {
    this.ensureTodayAndLoad();
    const rate = resolveModelRate(tier, modelName);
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
    this.saveToDisk();
    return usage;
  }

  getSummary(): CostSummary {
    this.ensureTodayAndLoad();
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
