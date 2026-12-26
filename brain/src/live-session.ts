import { EventEmitter } from 'node:events';
import type { LinengDiveConfig } from './types.ts';
import { FrameDiffDetector } from './frame-diff.ts';
import { GeminiClient } from './gemini-client.ts';

export interface LiveToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

export const MAX_LIVE_RECONNECT_ATTEMPTS = 6;
export const MAX_LIVE_RECONNECT_WINDOW_MS = 180_000;

export interface LiveReconnectStatus {
  attempt: number;
  maxAttempts: number;
  exhausted: boolean;
  message: string;
}

export interface LiveSessionHandlers {
  onAudioOutput?: (base64Pcm24k: string) => void;
  onTextOutput?: (text: string) => void;
  onInterrupted?: () => void;
  onToolCall: (call: LiveToolCall) => Promise<Record<string, unknown>>;
  onStateChange?: (state: 'connecting' | 'connected' | 'reconnecting' | 'closed') => void;
  onReconnectStatus?: (status: LiveReconnectStatus) => void;
}

const LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/**
 * Full-duplex Gemini Live API session controller:
 * - Bidirectional audio streaming (16kHz PCM in / 24kHz PCM out)
 * - 1 FPS frame-diff-gated screen context streaming (never spams static screens)
 * - Context window compression + automatic session resumption across reconnects
 * - Asynchronous function calling (desktop_execute_goal / annotate / escalate)
 */
export class GeminiLiveSession extends EventEmitter {
  private readonly config: LinengDiveConfig;
  private readonly gemini: GeminiClient;
  private readonly handlers: LiveSessionHandlers;
  private readonly frameDiff = new FrameDiffDetector();
  private readonly createSocket: (url: string) => WebSocketLike;

  private ws: WebSocketLike | null = null;
  private resumptionHandle: string | undefined;
  private closedByUser = false;
  private lastVideoSentAt = 0;
  private reconnectAttempts = 0;
  private reconnectStartedAt: number | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly maxReconnectAttempts: number;
  private readonly maxReconnectWindowMs: number;
  private readonly reconnectDelayMs?: (attempt: number) => number;

  constructor(
    config: LinengDiveConfig,
    handlers: LiveSessionHandlers,
    opts: {
      createSocket?: (url: string) => WebSocketLike;
      maxReconnectAttempts?: number;
      maxReconnectWindowMs?: number;
      reconnectDelayMs?: (attempt: number) => number;
    } = {},
  ) {
    super();
    this.config = config;
    this.gemini = new GeminiClient(config);
    this.handlers = handlers;
    this.createSocket =
      opts.createSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? MAX_LIVE_RECONNECT_ATTEMPTS;
    this.maxReconnectWindowMs = opts.maxReconnectWindowMs ?? MAX_LIVE_RECONNECT_WINDOW_MS;
    this.reconnectDelayMs = opts.reconnectDelayMs;
  }

  getResumptionHandle(): string | undefined {
    return this.resumptionHandle;
  }

  connect(): void {
    if (!this.gemini.hasApiKey()) {
      throw new Error('GEMINI_API_KEY is required for Gemini Live voice session');
    }
    this.closedByUser = false;
    this.handlers.onStateChange?.(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const url = `${LIVE_WS_BASE}?key=${encodeURIComponent(this.config.geminiApiKey!)}`;
    const ws = this.createSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      this.reconnectStartedAt = null;
      const setup = this.gemini.buildLiveSetupPayload(
        'You are linengdive, a concise real-time desktop assistant. Speak briefly, call desktop_execute_goal for actions, desktop_annotate_guide for highlights, and escalate_to_antigravity for coding/terminal work.',
        this.resumptionHandle,
      );
      ws.send(JSON.stringify(setup));
      this.handlers.onStateChange?.('connected');
    });

    ws.addEventListener('message', (event: unknown) => {
      const data = (event as { data?: unknown })?.data;
      const raw = typeof data === 'string' ? data : String(data ?? '');
      void this.handleServerMessage(raw);
    });

    ws.addEventListener('close', () => {
      if (this.closedByUser) {
        this.handlers.onStateChange?.('closed');
        return;
      }
      const now = Date.now();
      if (this.reconnectStartedAt === null) this.reconnectStartedAt = now;
      const elapsedMs = now - this.reconnectStartedAt;
      if (this.reconnectAttempts >= this.maxReconnectAttempts || elapsedMs >= this.maxReconnectWindowMs) {
        this.closedByUser = true;
        this.handlers.onReconnectStatus?.({
          attempt: this.reconnectAttempts,
          maxAttempts: this.maxReconnectAttempts,
          exhausted: true,
          message: `Live voice reconnect stopped after ${this.reconnectAttempts}/${this.maxReconnectAttempts} attempts (context may be reset).`,
        });
        this.handlers.onStateChange?.('closed');
        return;
      }
      this.reconnectAttempts += 1;
      this.handlers.onStateChange?.('reconnecting');
      this.handlers.onReconnectStatus?.({
        attempt: this.reconnectAttempts,
        maxAttempts: this.maxReconnectAttempts,
        exhausted: false,
        message: `Reconnecting (${this.reconnectAttempts}/${this.maxReconnectAttempts}) — previous voice context may reset.`,
      });
      const delay = this.reconnectDelayMs
        ? this.reconnectDelayMs(this.reconnectAttempts)
        : Math.min(5000, 300 * Math.pow(2, this.reconnectAttempts - 1));
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.closedByUser) this.connect();
      }, delay);
    });

    ws.addEventListener('error', (err: unknown) => {
      this.emit('error', err);
    });
  }

  sendAudioChunk(base64Pcm16k: string): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          mediaChunks: [{ mimeType: 'audio/pcm;rate=16000', data: base64Pcm16k }],
        },
      }),
    );
    return true;
  }

  /** Streams a JPEG screen frame capped at 1 FPS and skipped when frameHash is unchanged. */
  sendVideoFrame(jpegBase64: string, frameHash: string, nowMs = Date.now()): boolean {
    if (this.config.privacyMode === 'ax_only') return false;
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (nowMs - this.lastVideoSentAt < 1000) return false;
    if (!this.frameDiff.check(frameHash).changed) return false;

    this.lastVideoSentAt = nowMs;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          mediaChunks: [{ mimeType: 'image/jpeg', data: jpegBase64 }],
        },
      }),
    );
    return true;
  }

  sendInterrupt(): void {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ clientContent: { turnComplete: true } }));
    }
    this.handlers.onInterrupted?.();
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.handlers.onStateChange?.('closed');
  }

  async handleServerMessage(raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    // Track session resumption handle for seamless long-session reconnects
    const resumption = msg.sessionResumptionUpdate as { newHandle?: string } | undefined;
    if (resumption?.newHandle) {
      this.resumptionHandle = resumption.newHandle;
    }

    const serverContent = msg.serverContent as
      | {
          interrupted?: boolean;
          modelTurn?: {
            parts?: Array<{
              text?: string;
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        }
      | undefined;

    if (serverContent?.interrupted) {
      this.handlers.onInterrupted?.();
    }

    for (const part of serverContent?.modelTurn?.parts ?? []) {
      if (part.text) this.handlers.onTextOutput?.(part.text);
      if (part.inlineData?.mimeType?.startsWith('audio/pcm') && part.inlineData.data) {
        this.handlers.onAudioOutput?.(part.inlineData.data);
      }
    }

    // Handle asynchronous function calling
    const toolCall = msg.toolCall as { functionCalls?: LiveToolCall[] } | undefined;
    if (toolCall?.functionCalls?.length) {
      const responses = [];
      for (const call of toolCall.functionCalls) {
        const result = await this.handlers.onToolCall(call);
        responses.push({ id: call.id, name: call.name, response: result });
      }
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
      }
    }
  }
}
