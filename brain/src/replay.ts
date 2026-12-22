import fs from 'node:fs';
import path from 'node:path';
import type { TraceEntry } from './types.ts';

export interface ReplaySummary {
  totalTraces: number;
  okCount: number;
  blockedCount: number;
  abortedCount: number;
  errorCount: number;
  p50DurationMs: number;
  p95DurationMs: number;
  entries: TraceEntry[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx];
}

export function loadReplaySummary(
  dataDir: string,
  opts: { limit?: number; sessionId?: string } = {},
): ReplaySummary {
  const filePath = path.join(dataDir, 'traces.jsonl');
  if (!fs.existsSync(filePath)) {
    return {
      totalTraces: 0,
      okCount: 0,
      blockedCount: 0,
      abortedCount: 0,
      errorCount: 0,
      p50DurationMs: 0,
      p95DurationMs: 0,
      entries: [],
    };
  }
  const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
  let entries = lines
    .map((l) => {
      try {
        return JSON.parse(l) as TraceEntry;
      } catch {
        return null;
      }
    })
    .filter((e): e is TraceEntry => e !== null);

  if (opts.sessionId) {
    entries = entries.filter((e) => e.sessionId === opts.sessionId);
  }
  const limit = Math.max(1, opts.limit ?? 25);
  const sliced = entries.slice(-limit);
  const durations = sliced.map((e) => e.durationMs).sort((a, b) => a - b);

  return {
    totalTraces: sliced.length,
    okCount: sliced.filter((e) => e.outcome === 'ok').length,
    blockedCount: sliced.filter((e) => e.outcome === 'blocked').length,
    abortedCount: sliced.filter((e) => e.outcome === 'aborted').length,
    errorCount: sliced.filter((e) => e.outcome === 'error').length,
    p50DurationMs: percentile(durations, 50),
    p95DurationMs: percentile(durations, 95),
    entries: sliced,
  };
}

export function formatReplayTable(summary: ReplaySummary): string {
  if (summary.entries.length === 0) {
    return 'linengdive replay: no recorded execution traces found.';
  }
  const header = [
    '#'.padEnd(3),
    'Session'.padEnd(11),
    'App'.padEnd(14),
    'Mode/Tier'.padEnd(18),
    'Obs'.padStart(5),
    'Plan'.padStart(6),
    'Safe'.padStart(5),
    'Act'.padStart(5),
    'Total'.padStart(7),
    'Out'.padEnd(8),
    'Intent',
  ].join(' ');
  const sep = '-'.repeat(104);

  const rows = summary.entries.map((e, idx) => {
    const t = e.timings;
    const obs = t ? `${Math.round(t.observeMs)}m` : '-';
    const plan = t ? `${Math.round(t.planMs)}m` : '-';
    const safe = t ? `${Math.round(t.safetyMs)}m` : '-';
    const act = t ? `${Math.round(t.actMs)}m` : '-';
    const total = `${Math.round(e.durationMs)}ms`;
    const tierShort = e.tier.replace('L1_AX_SEMANTIC', 'L1_AX').replace('L2_VISUAL_CU', 'L2_VIS');
    const modeTier = `${e.mode ?? 'act'}/${tierShort}`.slice(0, 18);
    const app = (e.appName || 'Desktop').slice(0, 14);
    const intent = (e.action?.intent || '').slice(0, 34);
    return [
      String(idx + 1).padEnd(3),
      (e.sessionId || '-').slice(0, 11).padEnd(11),
      app.padEnd(14),
      modeTier.padEnd(18),
      obs.padStart(5),
      plan.padStart(6),
      safe.padStart(5),
      act.padStart(5),
      total.padStart(7),
      e.outcome.padEnd(8),
      intent,
    ].join(' ');
  });

  const footer = `Summary: ${summary.totalTraces} step(s) · ok=${summary.okCount} blocked=${summary.blockedCount} aborted=${summary.abortedCount} error=${summary.errorCount} · p50=${Math.round(summary.p50DurationMs)}ms p95=${Math.round(summary.p95DurationMs)}ms`;
  return [header, sep, ...rows, sep, footer].join('\n');
}
