import type { ActionType, DesktopAction, GroundingTier } from './types.ts';

const VALID_ACTION_TYPES = new Set<ActionType>([
  'click',
  'double_click',
  'right_click',
  'type',
  'hotkey',
  'scroll',
  'open_app',
  'annotate',
  'done',
]);

/**
 * Parses a single NDJSON line emitted by a streaming planner model into a DesktopAction.
 * Ignores blank lines, markdown fences, and non-action commentary lines.
 */
export function parseActionLine(
  rawLine: string,
  defaultTier: GroundingTier = 'L1_AX_SEMANTIC',
): DesktopAction | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('//') || trimmed.startsWith('#')) {
    return null;
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawType = String(obj.type ?? '').trim() as ActionType;
  if (!VALID_ACTION_TYPES.has(rawType)) return null;

  const targetIndex =
    typeof obj.targetIndex === 'number' && Number.isFinite(obj.targetIndex) && obj.targetIndex >= 1
      ? Math.round(obj.targetIndex)
      : undefined;

  return {
    type: rawType,
    tier:
      obj.tier === 'L0_DIRECT' || obj.tier === 'L1_AX_SEMANTIC' || obj.tier === 'L2_VISUAL_CU'
        ? obj.tier
        : defaultTier,
    targetIndex,
    targetNodeId: typeof obj.targetNodeId === 'string' ? obj.targetNodeId : undefined,
    targetLabel: typeof obj.targetLabel === 'string' ? obj.targetLabel : undefined,
    x: typeof obj.x === 'number' && Number.isFinite(obj.x) ? obj.x : undefined,
    y: typeof obj.y === 'number' && Number.isFinite(obj.y) ? obj.y : undefined,
    text: typeof obj.text === 'string' ? obj.text : undefined,
    appName: typeof obj.appName === 'string' ? obj.appName : undefined,
    keys: Array.isArray(obj.keys) ? obj.keys.map((k) => String(k)) : undefined,
    deltaX: typeof obj.deltaX === 'number' && Number.isFinite(obj.deltaX) ? obj.deltaX : undefined,
    deltaY: typeof obj.deltaY === 'number' && Number.isFinite(obj.deltaY) ? obj.deltaY : undefined,
    intent: typeof obj.intent === 'string' && obj.intent.trim() ? obj.intent.trim() : `Streamed ${rawType}`,
    confidence:
      typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
        ? Math.max(0, Math.min(1, obj.confidence))
        : 0.85,
  };
}

/**
 * Incremental NDJSON line-by-line action dispatcher (inspired by Freefall's line-by-line streaming).
 * Emits parsed DesktopActions immediately as each newline arrives instead of waiting for full model completion.
 */
export class StreamingLineDispatcher {
  private buffer = '';
  private readonly defaultTier: GroundingTier;

  constructor(defaultTier: GroundingTier = 'L1_AX_SEMANTIC') {
    this.defaultTier = defaultTier;
  }

  push(chunk: string): DesktopAction[] {
    this.buffer += chunk;
    const actions: DesktopAction[] = [];
    let nl = this.buffer.indexOf('\n');
    while (nl !== -1) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      const parsed = parseActionLine(line, this.defaultTier);
      if (parsed) actions.push(parsed);
      nl = this.buffer.indexOf('\n');
    }
    return actions;
  }

  flush(): DesktopAction[] {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (!rest) return [];
    const parsed = parseActionLine(rest, this.defaultTier);
    return parsed ? [parsed] : [];
  }
}

export async function* streamActionsFromTextChunks(
  chunks: AsyncIterable<string>,
  defaultTier: GroundingTier = 'L1_AX_SEMANTIC',
): AsyncGenerator<DesktopAction> {
  const dispatcher = new StreamingLineDispatcher(defaultTier);
  for await (const chunk of chunks) {
    for (const action of dispatcher.push(chunk)) {
      yield action;
    }
  }
  for (const action of dispatcher.flush()) {
    yield action;
  }
}
