import net from 'node:net';
import { EventEmitter } from 'node:events';
import type {
  BackgroundActionParams,
  CaptureFrame,
  DesktopContext,
  LocalSpeechResult,
  NativeAdapter,
  OverlayAnnotation,
} from './types.ts';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Unix Domain Socket JSON-RPC 2.0 client connecting to the native Swift LinengDiveApp.
 * Receives asynchronous emergency-stop and HUD goal submission events.
 */
export class UnixIPCClient extends EventEmitter implements NativeAdapter {
  private readonly socketPath: string;
  private socket: net.Socket | null = null;
  private buffer = '';
  private seq = 0;
  private pending = new Map<string, PendingCall>();

  constructor(socketPath: string = '/tmp/linengdive.sock') {
    super();
    this.socketPath = socketPath;
  }

  async connect(timeoutMs: number = 2000): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    await new Promise<void>((resolve, reject) => {
      const sock = net.createConnection(this.socketPath);
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`IPC connection timed out: ${this.socketPath}`));
      }, timeoutMs);

      sock.once('connect', () => {
        clearTimeout(timer);
        this.socket = sock;
        sock.on('data', (chunk) => this.handleData(chunk));
        sock.on('close', () => {
          this.socket = null;
          for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error('IPC socket closed'));
          }
          this.pending.clear();
        });
        resolve();
      });

      sock.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  close(): void {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }

  private handleData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    let nl = this.buffer.indexOf('\n');
    while (nl !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line.length > 0) {
        this.handleMessage(line);
      }
      nl = this.buffer.indexOf('\n');
    }
  }

  private handleMessage(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    if (typeof msg.id === 'string' && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string };
        p.reject(new Error(errObj.message || 'IPC RPC error'));
      } else {
        p.resolve(msg.result);
      }
      return;
    }

    if (typeof msg.method === 'string') {
      this.emit(msg.method, msg.params);
    }
  }

  private async call<T>(method: string, params?: Record<string, unknown>, timeoutMs = 15000): Promise<T> {
    await this.connect();
    const id = `req_${++this.seq}`;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? null }) + '\n';

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`IPC timeout for ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      this.socket!.write(payload, 'utf8', (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.call<{ ok?: boolean }>('ping', undefined, 1500);
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  getPermissions(): Promise<{ accessibility: boolean; screenRecording: boolean; microphone: boolean }> {
    return this.call('permissions.status');
  }

  getContext(): Promise<DesktopContext> {
    return this.call<DesktopContext>('context.get');
  }

  captureFrame(opts?: { maxDimension?: number; activeWindowOnly?: boolean }): Promise<CaptureFrame> {
    return this.call<CaptureFrame>('screen.capture', {
      maxDimension: opts?.maxDimension ?? 1280,
      activeWindowOnly: opts?.activeWindowOnly ?? false,
    });
  }

  async setBlacklist(bundleIds: string[]): Promise<void> {
    await this.call('privacy.set_blacklist', { bundleIds });
  }

  async click(x: number, y: number, button: 'left' | 'right' = 'left', clickCount = 1, calmMs = 300): Promise<void> {
    await this.call('input.click', { x, y, button, clickCount, calmMs });
  }

  async requestConfirm(intent: string, reason: string, timeoutSec = 30): Promise<boolean> {
    const res = await this.call<{ approved?: boolean }>(
      'confirm.request',
      { intent, reason, timeoutSec },
      (timeoutSec + 5) * 1000,
    );
    return Boolean(res?.approved);
  }

  async typeText(text: string): Promise<void> {
    await this.call('input.type', { text });
  }

  async scroll(deltaY: number, deltaX = 0): Promise<void> {
    await this.call('input.scroll', { deltaY, deltaX });
  }

  async drawOverlay(annotation: OverlayAnnotation): Promise<void> {
    await this.call('overlay.draw', annotation as unknown as Record<string, unknown>);
  }

  async updateHUD(state: string, text: string, costUsd?: number): Promise<void> {
    await this.call('hud.update', { state, text, costUsd });
  }

  async setLanguage(language: 'zh' | 'en'): Promise<void> {
    await this.call('app.set_language', { language });
  }

  async startAudio(): Promise<void> {
    await this.call('audio.start');
  }

  async stopAudio(): Promise<void> {
    await this.call('audio.stop');
  }

  async playAudio24k(pcm24kBase64: string): Promise<void> {
    await this.call('audio.play_pcm24k', { pcm24kBase64 });
  }

  async interruptAudio(): Promise<void> {
    await this.call('audio.interrupt');
  }

  async performBackgroundAction(params: BackgroundActionParams): Promise<boolean> {
    const res = await this.call<{ ok?: boolean }>('ax.perform_action', {
      nodeId: params.nodeId,
      role: params.role,
      title: params.title,
      actionKind: params.actionKind,
      text: params.text,
    });
    return Boolean(res?.ok);
  }

  async openApp(appName: string): Promise<boolean> {
    const res = await this.call<{ ok?: boolean }>('app.open', { appName });
    return Boolean(res?.ok);
  }

  async pressHotkey(keys: string[]): Promise<void> {
    await this.call('input.hotkey', { keys });
  }

  async listenOnce(opts?: { timeoutSec?: number; language?: 'zh' | 'en' }): Promise<LocalSpeechResult> {
    const timeoutSec = Math.max(3, Math.min(20, opts?.timeoutSec ?? 7));
    return this.call<LocalSpeechResult>(
      'speech.listen_once',
      { timeoutSec, language: opts?.language ?? 'zh' },
      (timeoutSec + 6) * 1000,
    );
  }

  async resetAbort(): Promise<void> {
    await this.call('input.reset_abort');
  }
}
