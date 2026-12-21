import fs from 'node:fs';
import path from 'node:path';

export type AppNotesMap = Record<string, string[]>;

const MAX_APPS = 10;
const MAX_NOTES_PER_APP = 5;

// DeskDive-inspired secret hygiene: refuse saving API keys, tokens, or passwords in Per-App Notes
const SECRET_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/, label: 'OpenAI/Anthropic API key' },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/, label: 'Google API key' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, label: 'GitHub token' },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i, label: 'Bearer token' },
  { pattern: /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/, label: 'Private key block' },
  { pattern: /\b(password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*\S{4,}/i, label: 'Credential assignment' },
  { pattern: /(密码|口令|密钥)\s*[:：=]\s*\S{4,}/, label: '中文凭据赋值' },
];

export function detectSecretInText(text: string): string | null {
  for (const item of SECRET_PATTERNS) {
    if (item.pattern.test(text)) return item.label;
  }
  return null;
}

/**
 * Freefall-inspired Per-App Notes store (~/.linengdive/app-notes.json).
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
    const secretHit = detectSecretInText(text);
    if (secretHit) {
      throw new Error(`Rejected note containing potential secret (${secretHit}). Never store credentials in Per-App Notes.`);
    }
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
