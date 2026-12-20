import fs from 'node:fs';
import path from 'node:path';

export type AppNotesMap = Record<string, string[]>;

const MAX_APPS = 10;
const MAX_NOTES_PER_APP = 5;

/**
 * Freefall-inspired Per-App Notes store (~/.gravity-dive/app-notes.json).
 * Notes are only injected when the matching app is frontmost and never disable safety confirmations.
 */
export class AppNotesStore {
  private readonly filePath: string;
  private notes: AppNotesMap = {};

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'app-notes.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        this.notes = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as AppNotesMap;
      }
    } catch {
      this.notes = {};
    }
  }

  private save(): void {
    fs.writeFileSync(this.filePath, JSON.stringify(this.notes, null, 2), 'utf8');
  }

  listAll(): AppNotesMap {
    return { ...this.notes };
  }

  getForApp(appName: string, bundleId?: string): string[] {
    const out: string[] = [];
    for (const [key, list] of Object.entries(this.notes)) {
      const k = key.toLowerCase();
      if (
        (appName && appName.toLowerCase() === k) ||
        (bundleId && bundleId.toLowerCase() === k)
      ) {
        out.push(...list);
      }
    }
    return out;
  }

  addNote(appKey: string, note: string): AppNotesMap {
    const key = appKey.trim();
    const text = note.trim();
    if (!key || !text) return this.listAll();
    if (!this.notes[key] && Object.keys(this.notes).length >= MAX_APPS) {
      throw new Error(`Maximum ${MAX_APPS} apps reached for per-app notes.`);
    }
    const existing = this.notes[key] ?? [];
    if (existing.length >= MAX_NOTES_PER_APP) {
      throw new Error(`Maximum ${MAX_NOTES_PER_APP} notes per app reached for "${key}".`);
    }
    this.notes[key] = [...existing, text];
    this.save();
    return this.listAll();
  }

  removeApp(appKey: string): AppNotesMap {
    delete this.notes[appKey.trim()];
    this.save();
    return this.listAll();
  }

  clear(): void {
    this.notes = {};
    this.save();
  }
}
