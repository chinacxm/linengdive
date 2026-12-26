import { EventEmitter } from 'node:events';
import type { LinengDiveConfig } from './types.ts';
import {
  MAX_LIVE_RECONNECT_ATTEMPTS,
  MAX_LIVE_RECONNECT_WINDOW_MS,
  type LiveSessionHandlers,
  type LiveToolCall,
  type WebSocketLike,
} from './live-session.ts';
import { FrameDiffDetector } from './frame-diff.ts';

const DEFAULT_OPENAI_REALTIME_URL = 'wss://api.openai.com/v1/realtime';

const REALTIME_TOOLS = [
  {
    type: 'function',
    name: 'desktop_execute_goal',
    description: 'Execute a short desktop UI goal on the current screen.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Concise desktop UI goal to execute.' },
      },
      required: ['goal'],
    },
  },
  {
    type: 'function',
    name: 'desktop_annotate_guide',
    description: 'Highlight and guide the user toward a UI target without clicking.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Target UI element or label to highlight.' },
      },
      required: ['target'],
    },
  },
  {
    type: 'function',
    name: 'escalate_to_antigravity',
    description: 'Hand off complex coding, git, or terminal engineering work to Antigravity.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Engineering task prompt for Antigravity.' },
      },
      required: ['prompt'],
    },
  },
];

export function resolveOpenAIRealtimeUrl(config: Pick<LinengDiveConfig, 'apiBaseUrl' | 'liveModel'>): string {
  const rawModel = (config.liveModel || '').trim();
  const effectiveModel =
    !rawModel || /^gemini[-_]/i.test(rawModel) ? 'gpt-4o-realtime-preview' : rawModel;
  const model = encodeURIComponent(effectiveModel);
  const rawBase = (config.apiBaseUrl ?? '').trim();
  if (!rawBase) {
    return `${DEFAULT_OPENAI_REALTIME_URL}?model=${model}`;
  }
  const normalized = rawBase
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://')
    .replace(/\/+$/, '');
  const endpoint = normalized.endsWith('/realtime')
    ? normalized
    : normalized.endsWith('/v1')
      ? `${normalized}/realtime`
      : `${normalized}/v1/realtime`;
  return endpoint.includes('?') ? endpoint : `${endpoint}?model=${model}`;
}

/**
 * OpenAI Realtime API WebSocket session adapter (`liveProtocol: 'openai_realtime'`).
 * Mirrors GeminiLiveSession's interface so DaemonController can hot-switch protocols cleanly.
 */
export class OpenAIRealtimeSession extends EventEmitter {
  private readonly config: LinengDiveConfig;
  private readonly handlers: LiveSessionHandlers;
  private readonly frameDiff = new FrameDiffDetector();
  private readonly createSocket: (url: string, headers: Record<string, string>) => WebSocketLike;

  private ws: WebSocketLike | null = null;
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
      createSocket?: (url: string, headers: Record<string, string>) => WebSocketLike;
      maxReconnectAttempts?: number;
      maxReconnectWindowMs?: number;
      reconnectDelayMs?: (attempt: number) => number;
    } = {},
  ) {
    super();
    this.config = config;
    this.handlers = handlers;
    this.createSocket =
      opts.createSocket ??
      ((url: string, headers: Record<string, string>) => {
        // Node 22 undici WebSocket accepts { headers } as second arg; cast for WebSocketLike parity
        return new (WebSocket as unknown as new (u: string, init?: unknown) => WebSocketLike)(url, {
          headers,
        });
      });
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? MAX_LIVE_RECONNECT_ATTEMPTS;
    this.maxReconnectWindowMs = opts.maxReconnectWindowMs ?? MAX_LIVE_RECONNECT_WINDOW_MS;
    this.reconnectDelayMs = opts.reconnectDelayMs;
  }

  private getApiKey(): string {
    return (this.config.openaiCompatApiKey || process.env.OPENAI_API_KEY || '').trim();
  }

  connect(): void {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY (or openaiCompatApiKey) is required for OpenAI Realtime voice session');
    }
    this.closedByUser = false;
    this.handlers.onStateChange?.(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const url = resolveOpenAIRealtimeUrl(this.config);
    const ws = this.createSocket(url, {
      Authorization: `Bearer ${apiKey}`,
      'OpenAI-Beta': 'realtime=v1',
    });
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      this.reconnectStartedAt = null;
      ws.send(
        JSON.stringify({
          type: 'session.update',
          session: {
            modalities: ['text', 'audio'],
            instructions:
              'You are linengdive, a concise real-time desktop assistant. Speak briefly, call desktop_execute_goal for actions, desktop_annotate_guide for highlights, and escalate_to_antigravity for coding/terminal work.',
            input_audio_format: 'pcm16',
            output_audio_format: 'pcm16',
            turn_detection: { type: 'server_vad' },
            tools: REALTIME_TOOLS,
            tool_choice: 'auto',
          },
        }),
      );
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
          message: `OpenAI Realtime reconnect stopped after ${this.reconnectAttempts}/${this.maxReconnectAttempts} attempts (context may be reset).`,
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
        type: 'input_audio_buffer.append',
        audio: base64Pcm16k,
      }),
    );
    return true;
  }

  /** Streams a JPEG screen frame capped at 1 FPS and skipped when frameHash is unchanged or in ax_only mode. */
  sendVideoFrame(jpegBase64: string, frameHash: string, nowMs = Date.now()): boolean {
    if (this.config.privacyMode === 'ax_only') return false;
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (nowMs - this.lastVideoSentAt < 1000) return false;
    if (!this.frameDiff.check(frameHash).changed) return false;

    this.lastVideoSentAt = nowMs;
    this.ws.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_image',
              image_url: `data:image/jpeg;base64,${jpegBase64}`,
            },
          ],
        },
      }),
    );
    return true;
  }

  sendInterrupt(): void {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ type: 'response.cancel' }));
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

    const type = String(msg.type ?? '');

    if (type === 'input_audio_buffer.speech_started') {
      this.handlers.onInterrupted?.();
      return;
    }

    if (type === 'response.audio.delta' && typeof msg.delta === 'string') {
      this.handlers.onAudioOutput?.(msg.delta);
      return;
    }

    if (
      (type === 'response.audio_transcript.delta' || type === 'response.text.delta') &&
      typeof msg.delta === 'string'
    ) {
      this.handlers.onTextOutput?.(msg.delta);
      return;
    }

    if (type === 'response.function_call_arguments.done') {
      const callId = String(msg.call_id ?? msg.item_id ?? 'call_0');
      const name = String(msg.name ?? '');
      let args: Record<string, unknown> = {};
      if (typeof msg.arguments === 'string' && msg.arguments.trim()) {
        try {
          args = JSON.parse(msg.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
      }
      const call: LiveToolCall = { id: callId, name, args };
      const result = await this.handlers.onToolCall(call);
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(
          JSON.stringify({
            type: 'conversation.item.create',
            item: {
              type: 'function_call_output',
              call_id: callId,
              output: JSON.stringify(result),
            },
          }),
        );
        this.ws.send(JSON.stringify({ type: 'response.create' }));
      }
    }
  }
}
