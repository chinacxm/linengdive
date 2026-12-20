import fs from 'node:fs';
import path from 'node:path';
import type { TraceEntry } from './types.ts';

/**
 * Local-first JSONL audit trace store. Supports privacy cleanup and dashboard queries.
 */
export class TraceStore {
  private readonly traceFile: string;
  private entries: TraceEntry[] = [];

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.traceFile = path.join(dataDir, 'traces.jsonl');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.traceFile)) return;
      const lines = fs.readFileSync(this.traceFile, 'utf8').split('\n').filter(Boolean);
      this.entries = lines.slice(-200).map((l) => JSON.parse(l) as TraceEntry);
    } catch {
      this.entries = [];
    }
  }

  append(entry: TraceEntry): void {
    this.entries.push(entry);
    if (this.entries.length > 500) {
      this.entries = this.entries.slice(-500);
    }
    fs.appendFileSync(this.traceFile, JSON.stringify(entry) + '\n', 'utf8');
  }

  list(limit = 50): TraceEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  clear(): void {
    this.entries = [];
    if (fs.existsSync(this.traceFile)) {
      fs.writeFileSync(this.traceFile, '', 'utf8');
    }
  }
}
