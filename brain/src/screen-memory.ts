import fs from 'node:fs';
import path from 'node:path';
import type { AXNode, DesktopContext } from './types.ts';

export interface ScreenMemoryEntry {
  timestamp: string;
  epochMs: number;
  appName: string;
  bundleId: string;
  windowTitle: string;
  summary: string;
  nodeCount: number;
}

export interface ScreenMemoryQuery {
  sinceMinutes?: number;
  keyword?: string;
  appName?: string;
  limit?: number;
}

const REDACTION_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z ]*PRIVATE KEY-----/g, replacement: '[REDACTED_PRIVATE_KEY]' },
  { pattern: /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/g, replacement: '[REDACTED_PRIVATE_KEY]' },
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_GITHUB_TOKEN]' },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, replacement: 'Bearer [REDACTED]' },
  { pattern: /\b(password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token)\s*([:=])\s*\S{4,}/gi, replacement: '$1$2[REDACTED]' },
  { pattern: /(密码|口令|密钥)\s*([:：=])\s*\S{4,}/g, replacement: '$1$2[REDACTED]' },
];

export function redactSecretsInText(text: string): string {
  let out = text;
  for (const rule of REDACTION_PATTERNS) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
}

function collectCompactAXText(nodes: AXNode[], maxChars = 480): string {
  const parts: string[] = [];
  let len = 0;

  function visit(list: AXNode[]): void {
    for (const node of list) {
      if (len >= maxChars) return;
      const roleLower = (node.role || '').toLowerCase();
      if (roleLower.includes('securetext') || roleLower.includes('password')) {
        continue;
      }
      const candidate = [node.title, node.value]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim())
        .join(': ');
      if (candidate) {
        parts.push(candidate);
        len += candidate.length + 3;
      }
      if (node.children?.length) {
        visit(node.children);
      }
    }
  }

  visit(nodes);
  return redactSecretsInText(parts.join(' | ')).slice(0, maxChars);
}

/**
 * MiniSkydive-inspired local time-window ScreenMemoryStore (`screen-memory.jsonl`).
 * Privacy invariants:
 * - Opt-in only (`screenMemoryEnabled`).
 * - Never records blacklisted apps (`appBlacklist`).
 * - Never stores raw screenshots or password field values.
 * - Redacts secrets (API keys, tokens, private keys, credential assignments) before persisting.
 */
export class ScreenMemoryStore {
  private readonly filePath: string;
  private readonly maxEntries: number;
  private entries: ScreenMemoryEntry[] = [];

  constructor(dataDir: string, opts: { maxEntries?: number } = {}) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'screen-memory.jsonl');
    this.maxEntries = opts.maxEntries ?? 500;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const lines = fs
        .readFileSync(this.filePath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const parsed: ScreenMemoryEntry[] = [];
      for (const line of lines) {
        try {
          parsed.push(JSON.parse(line) as ScreenMemoryEntry);
        } catch {
          // skip corrupt JSONL line
        }
      }
      this.entries = parsed.slice(-this.maxEntries);
    } catch {
      this.entries = [];
    }
  }

  private isBlacklisted(bundleId: string, appName: string, blacklist: string[]): boolean {
    const bid = (bundleId || '').trim().toLowerCase();
    const app = (appName || '').trim().toLowerCase();
    return blacklist.some((item) => {
      const rule = item.trim().toLowerCase();
      if (!rule) return false;
      return bid === rule || app === rule || (bid && bid.includes(rule)) || (app && app.includes(rule));
    });
  }

  record(
    ctx: DesktopContext,
    opts: {
      enabled: boolean;
      blacklist?: string[];
      extraSummary?: string;
      nowMs?: number;
    },
  ): ScreenMemoryEntry | null {
    if (!opts.enabled) return null;
    if (this.isBlacklisted(ctx.bundleId, ctx.appName, opts.blacklist ?? [])) {
      return null;
    }

    const epochMs = opts.nowMs ?? Date.now();
    const axText = collectCompactAXText(ctx.axNodes ?? []);
    const extra = opts.extraSummary ? redactSecretsInText(opts.extraSummary.trim()) : '';
    const summary = [extra, axText].filter(Boolean).join(' — ').slice(0, 600);

    const entry: ScreenMemoryEntry = {
      timestamp: new Date(epochMs).toISOString(),
      epochMs,
      appName: ctx.appName || 'Unknown',
      bundleId: ctx.bundleId || '',
      windowTitle: redactSecretsInText(ctx.windowTitle || '').slice(0, 200),
      summary,
      nodeCount: ctx.nodeCount ?? 0,
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries);
      fs.writeFileSync(
        this.filePath,
        `${this.entries.map((e) => JSON.stringify(e)).join('\n')}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
    } else {
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    }
    return entry;
  }

  query(q: ScreenMemoryQuery = {}, nowMs = Date.now()): ScreenMemoryEntry[] {
    const limit = Math.max(1, Math.min(200, q.limit ?? 20));
    const minEpoch =
      typeof q.sinceMinutes === 'number' && q.sinceMinutes > 0
        ? nowMs - q.sinceMinutes * 60_000
        : 0;
    const kw = (q.keyword ?? '').trim().toLowerCase();
    const appFilter = (q.appName ?? '').trim().toLowerCase();

    const matched: ScreenMemoryEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (minEpoch > 0 && e.epochMs < minEpoch) continue;
      if (appFilter && !e.appName.toLowerCase().includes(appFilter) && !e.bundleId.toLowerCase().includes(appFilter)) {
        continue;
      }
      if (kw) {
        const hay = `${e.appName} ${e.bundleId} ${e.windowTitle} ${e.summary}`.toLowerCase();
        if (!hay.includes(kw)) continue;
      }
      matched.push(e);
      if (matched.length >= limit) break;
    }
    return matched;
  }

  count(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries = [];
    try {
      if (fs.existsSync(this.filePath)) {
        fs.unlinkSync(this.filePath);
      }
    } catch {
      // ignore
    }
  }
}
