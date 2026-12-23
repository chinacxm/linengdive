import fs from 'node:fs';
import path from 'node:path';
import type { TraceEntry } from './types.ts';

/**
 * Local-first JSONL audit trace store. Supports privacy cleanup and dashboard queries.
 */
export class TraceStore {
  private readonly traceFile: string;
  private readonly maxEntries: number;
  private entries: TraceEntry[] = [];

  constructor(dataDir: string, opts: { maxEntries?: number } = {}) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.traceFile = path.join(dataDir, 'traces.jsonl');
    this.maxEntries = Math.max(1, opts.maxEntries ?? 500);
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.traceFile)) return;
      const lines = fs.readFileSync(this.traceFile, 'utf8').split('\n').filter(Boolean);
      const parsed: TraceEntry[] = [];
      for (const line of lines) {
        try {
          parsed.push(JSON.parse(line) as TraceEntry);
        } catch {
          // skip corrupt JSONL line
        }
      }
      if (parsed.length > this.maxEntries) {
        this.entries = parsed.slice(-this.maxEntries);
        this.flush();
      } else {
        this.entries = parsed;
      }
    } catch {
      this.entries = [];
    }
  }

  private flush(): void {
    const content = this.entries.length > 0 ? `${this.entries.map((e) => JSON.stringify(e)).join('\n')}\n` : '';
    fs.writeFileSync(this.traceFile, content, { encoding: 'utf8', mode: 0o600 });
  }

  append(entry: TraceEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries);
      this.flush();
    } else {
      fs.appendFileSync(this.traceFile, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    }
  }

  list(limit = 50): TraceEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  clear(): void {
    this.entries = [];
    if (fs.existsSync(this.traceFile)) {
      fs.writeFileSync(this.traceFile, '', { encoding: 'utf8', mode: 0o600 });
    }
  }
}
