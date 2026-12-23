import type { AXNode, DesktopContext, LinengDiveConfig, GroundingTier, Rect } from './types.ts';

export interface IndexedAXElement {
  index: number;
  id: string;
  role: string;
  title: string;
  cx: number;
  cy: number;
  frame: Rect;
}

export interface RouteDecision {
  tier: GroundingTier;
  reason: string;
}

const SHELL_DIRECT_PATTERN =
  /(run\s+test|git\s+|npm\s+|pnpm\s+|edit\s+file|refactor|grep|find\s+files|compile|build\s+project|运行测试|改代码|重构|查日志|编译|提交代码)/i;

/**
 * Decides the cheapest, fastest execution tier for a user goal:
 * L0_DIRECT      -> Delegate to Antigravity Shell/Code/MCP or recorded Skill (0 visual tokens)
 * L1_AX_SEMANTIC -> Match target element via macOS AXUIElement tree (50-150ms, text tokens only)
 * L2_VISUAL_CU   -> Escalate to ScreenCaptureKit + Gemini Computer Use (canvas apps / empty AX / retry)
 */
export class HybridRouter {
  private readonly config: LinengDiveConfig;

  constructor(config: LinengDiveConfig) {
    this.config = config;
  }

  selectTier(params: {
    goal: string;
    context: DesktopContext;
    forceVisual?: boolean;
    l1FailedCount?: number;
    hasMatchingSkill?: boolean;
  }): RouteDecision {
    const { goal, context, forceVisual, l1FailedCount = 0, hasMatchingSkill = false } = params;

    if (hasMatchingSkill) {
      return { tier: 'L0_DIRECT', reason: 'Matching recorded Skill available for deterministic replay.' };
    }

    if (SHELL_DIRECT_PATTERN.test(goal)) {
      return { tier: 'L0_DIRECT', reason: 'Goal is better handled natively by Antigravity Shell/Code/Files tools.' };
    }

    if (this.config.privacyMode === 'ax_only') {
      return { tier: 'L1_AX_SEMANTIC', reason: 'Privacy mode locked to ax_only.' };
    }

    if (forceVisual) {
      return { tier: 'L2_VISUAL_CU', reason: 'Caller requested visual grounding.' };
    }

    if (l1FailedCount > 0) {
      return { tier: 'L2_VISUAL_CU', reason: `L1 semantic attempt failed (${l1FailedCount}x); escalating to visual check.` };
    }

    if (context.bundleId && this.config.knownCanvasApps.includes(context.bundleId)) {
      return { tier: 'L2_VISUAL_CU', reason: `Known canvas/self-drawn app (${context.bundleId}); skipping L1.` };
    }

    if (context.nodeCount < 3) {
      return { tier: 'L2_VISUAL_CU', reason: `AX tree sparse (${context.nodeCount} nodes); using visual grounding.` };
    }

    return { tier: 'L1_AX_SEMANTIC', reason: `Rich AX tree (${context.nodeCount} nodes) available for fast semantic grounding.` };
  }
}

/** Flattens AX tree into compact indexed nodes for low-token L1 reasoning. */
export function flattenAXNodes(nodes: AXNode[], maxItems = 120): AXNode[] {
  const out: AXNode[] = [];
  const stack: AXNode[] = [...nodes];
  while (stack.length > 0 && out.length < maxItems) {
    const node = stack.shift()!;
    if (node.title || node.value || node.description) {
      out.push(node);
    }
    if (node.children?.length) {
      stack.unshift(...node.children);
    }
  }
  return out;
}

/**
 * Builds a numbered `#1..#N` element table (Open-Skydive / Set-of-Marks style)
 * so models can reference `targetIndex: N` deterministically without coordinate hallucination.
 */
export function buildElementTable(nodes: AXNode[], maxItems = 90): IndexedAXElement[] {
  return flattenAXNodes(nodes, maxItems).map((n, idx) => ({
    index: idx + 1,
    id: n.id,
    role: n.role,
    title: n.title || n.description || n.value || n.role,
    cx: Math.round(n.frame.x + n.frame.width / 2),
    cy: Math.round(n.frame.y + n.frame.height / 2),
    frame: n.frame,
  }));
}

export function formatElementTableForPrompt(table: IndexedAXElement[]): string {
  return table
    .map((e) => `#${e.index} [${e.role}] "${e.title.replace(/"/g, "'")}" @(${e.cx},${e.cy}) id=${e.id}`)
    .join('\n');
}

export function resolveElementFromTable(
  table: IndexedAXElement[],
  ref: { targetIndex?: number; targetNodeId?: string },
): IndexedAXElement | null {
  if (typeof ref.targetIndex === 'number' && ref.targetIndex >= 1) {
    const byIdx = table.find((e) => e.index === ref.targetIndex);
    if (byIdx) return byIdx;
  }
  if (ref.targetNodeId) {
    const raw = ref.targetNodeId.trim();
    const hashMatch = raw.match(/^#?(\d+)$/);
    if (hashMatch) {
      const idx = Number(hashMatch[1]);
      const byHash = table.find((e) => e.index === idx);
      if (byHash) return byHash;
    }
    const byId = table.find((e) => e.id === raw);
    if (byId) return byId;
  }
  return null;
}

/** Deterministic local fuzzy matcher used before or alongside LLM L1 grounding. */
export function findBestAXNode(nodes: AXNode[], query: string): AXNode | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const flat = flattenAXNodes(nodes, 250);
  let best: { node: AXNode; score: number } | null = null;

  for (const node of flat) {
    const hay = `${node.title} ${node.description ?? ''} ${node.value ?? ''}`.toLowerCase();
    let score = 0;
    if (node.title.toLowerCase() === q) score = 100;
    else if (node.title.toLowerCase().includes(q)) score = 70;
    else if (hay.includes(q)) score = 45;
    else {
      const tokens = q.split(/\s+/).filter(Boolean);
      if (tokens.length > 0) {
        const hits = tokens.filter((t) => hay.includes(t)).length;
        // Require all query tokens to match so partial overlap like "Save as PDF" -> "Save"
        // is never treated as an exact target click match.
        if (hits === tokens.length) score = 40;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { node, score };
    }
  }
  return best?.node ?? null;
}
