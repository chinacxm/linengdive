import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';

export interface PersistentSessionOptions {
  binary: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  formatLine?: (prompt: string) => string;
  parseResult?: (line: string) => string | null;
}

/**
 * DeskDive-inspired persistent streaming CLI/ACP session manager.
 * Keeps a long-lived subprocess warm (e.g. `agy --print --input-format stream-json --output-format stream-json`
 * or `gemini --acp`) so subsequent desktop planning turns avoid 18-29s cold-start penalties.
 */
export class PersistentCLISession {
  private readonly opts: PersistentSessionOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private spawnCount = 0;
  private activeTurn: {
    resolve: (text: string) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
    collected: string[];
  } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: PersistentSessionOptions) {
    this.opts = opts;
  }

  getSpawnCount(): number {
    return this.spawnCount;
  }

  isRunning(): boolean {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  private ensureSpawned(): ChildProcessWithoutNullStreams {
    if (this.isRunning() && this.child) return this.child;

    const isWinCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.opts.binary);
    const child = spawn(this.opts.binary, this.opts.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: this.opts.env ?? process.env,
      cwd: this.opts.cwd ?? os.tmpdir(),
      shell: isWinCmdShim,
      windowsHide: true,
    });
    this.child = child;
    this.spawnCount += 1;
    this.buffer = '';

    child.stdout.on('data', (chunk) => {
      this.buffer += String(chunk);
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.handleOutputLine(line);
        nl = this.buffer.indexOf('\n');
      }
    });

    child.once('close', (code) => {
      this.child = null;
      if (this.activeTurn) {
        const turn = this.activeTurn;
        this.activeTurn = null;
        clearTimeout(turn.timer);
        if (turn.collected.length > 0) {
          turn.resolve(turn.collected.join('\n').trim());
        } else {
          turn.reject(new Error(`Persistent CLI exited unexpectedly (code=${code})`));
        }
      }
    });

    child.once('error', (err) => {
      this.child = null;
      if (this.activeTurn) {
        const turn = this.activeTurn;
        this.activeTurn = null;
        clearTimeout(turn.timer);
        turn.reject(err);
      }
    });

    return child;
  }

  private handleOutputLine(line: string): void {
    const turn = this.activeTurn;
    if (!turn) return;

    if (this.opts.parseResult) {
      const parsed = this.opts.parseResult(line);
      if (parsed !== null) {
        this.activeTurn = null;
        clearTimeout(turn.timer);
        turn.resolve(parsed);
      }
      return;
    }

    // Default NDJSON parser for `agy --output-format stream-json` & generic JSONL streams
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj.result === 'string' && obj.result.trim()) {
        this.activeTurn = null;
        clearTimeout(turn.timer);
        turn.resolve(obj.result.trim());
        return;
      }
      if (typeof obj.text === 'string' && obj.text.trim()) {
        turn.collected.push(obj.text.trim());
      }
      if (obj.type === 'result' || obj.done === true || obj.type === 'turn_complete') {
        const content =
          typeof obj.output === 'string'
            ? obj.output
            : typeof obj.content === 'string'
              ? obj.content
              : turn.collected.join('\n');
        this.activeTurn = null;
        clearTimeout(turn.timer);
        turn.resolve(content.trim());
      }
    } catch {
      // Plain text line fallback
      turn.collected.push(line);
    }
  }

  sendTurn(prompt: string, timeoutMs = 30000): Promise<string> {
    const run = async (): Promise<string> => {
      const child = this.ensureSpawned();
      const payload = this.opts.formatLine
        ? this.opts.formatLine(prompt)
        : JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } });

      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.activeTurn) {
            this.activeTurn = null;
            this.close();
            reject(new Error(`Persistent CLI turn timed out after ${timeoutMs}ms`));
          }
        }, timeoutMs);

        this.activeTurn = { resolve, reject, timer, collected: [] };
        child.stdin.write(payload + '\n', 'utf8', (err) => {
          if (err && this.activeTurn) {
            const t = this.activeTurn;
            this.activeTurn = null;
            clearTimeout(t.timer);
            reject(err);
          }
        });
      });
    };

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  close(): void {
    if (this.activeTurn) {
      clearTimeout(this.activeTurn.timer);
      this.activeTurn = null;
    }
    if (this.child) {
      this.child.kill('SIGTERM');
      this.child = null;
    }
  }
}
