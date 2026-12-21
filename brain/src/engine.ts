import crypto from 'node:crypto';
import type {
  DesktopAction,
  DesktopContext,
  LinengDiveConfig,
  NativeAdapter,
  ObservationEnvelope,
  SafetyDecision,
  TraceEntry,
} from './types.ts';
import { AppNotesStore } from './app-notes.ts';
import { CostTracker } from './cost-tracker.ts';
import { FrameDiffDetector } from './frame-diff.ts';
import { GeminiClient } from './gemini-client.ts';
import { UnifiedModelProvider } from './provider.ts';
import { SkillRecorder } from './recorder.ts';
import { HybridRouter, findBestAXNode } from './router.ts';
import { SafetyGuard } from './safety-guard.ts';
import { TraceStore } from './trace-store.ts';

export interface GoalExecutionResult {
  sessionId: string;
  status: 'completed' | 'needs_confirmation' | 'blocked' | 'escalate_antigravity' | 'aborted' | 'error';
  tierUsed: string;
  summary: string;
  actionType?: DesktopAction['type'];
  actionIntent?: string;
  usedLocalExactMatch?: boolean;
  pendingAction?: DesktopAction;
  safety?: SafetyDecision;
  estimatedUsd: number;
  durationMs: number;
}

/**
 * Maps coordinates returned by a vision model on a downscaled/window-cropped CaptureFrame
 * back into macOS logical screen coordinates for CGEvent & Overlay rendering.
 */
export function mapFrameCoordToScreen(
  x: number,
  y: number,
  frame: { width: number; height: number; sourceRect?: { x: number; y: number; width: number; height: number } },
  context: { displayWidth: number; displayHeight: number; windowFrame?: { x: number; y: number; width: number; height: number } | null },
  activeWindowOnly = false,
): { x: number; y: number } {
  const fw = Math.max(1, frame.width);
  const fh = Math.max(1, frame.height);
  const originX = frame.sourceRect?.x ?? (activeWindowOnly && context.windowFrame ? context.windowFrame.x : 0);
  const originY = frame.sourceRect?.y ?? (activeWindowOnly && context.windowFrame ? context.windowFrame.y : 0);
  const logicalW = frame.sourceRect?.width ?? (activeWindowOnly && context.windowFrame ? context.windowFrame.width : context.displayWidth);
  const logicalH = frame.sourceRect?.height ?? (activeWindowOnly && context.windowFrame ? context.windowFrame.height : context.displayHeight);
  return {
    x: Math.round(originX + (x / fw) * logicalW),
    y: Math.round(originY + (y / fh) * logicalH),
  };
}

export interface GoalLoopResult {
  sessionId: string;
  status: 'completed' | 'needs_confirmation' | 'blocked' | 'escalate_antigravity' | 'aborted' | 'max_steps' | 'error';
  totalSteps: number;
  escalations: number;
  steps: GoalExecutionResult[];
  summary: string;
  estimatedUsd: number;
  durationMs: number;
}

function contextSignature(ctx: DesktopContext): string {
  const titles = ctx.axNodes
    .flatMap((n) => [n.title, ...(n.children?.map((c) => c.title) ?? [])])
    .filter(Boolean)
    .slice(0, 20)
    .join('|');
  return `${ctx.bundleId}::${ctx.windowTitle}::${ctx.nodeCount}::${titles}`;
}

/**
 * linengdive Fast Reflex Engine orchestrator.
 * Keeps high-frequency observe -> ground -> safety -> act loops local
 * so Antigravity's main context stays lean and responsive.
 */
export class LinengDiveEngine {
  readonly config: LinengDiveConfig;
  readonly adapter: NativeAdapter;
  readonly safetyGuard: SafetyGuard;
  readonly costTracker: CostTracker;
  readonly router: HybridRouter;
  readonly gemini: GeminiClient;
  readonly provider: UnifiedModelProvider;
  readonly appNotes: AppNotesStore;
  readonly recorder: SkillRecorder;
  readonly traces: TraceStore;
  readonly frameDiff = new FrameDiffDetector();

  private aborted = false;

  constructor(config: LinengDiveConfig, adapter: NativeAdapter) {
    this.config = config;
    this.adapter = adapter;
    this.safetyGuard = new SafetyGuard(config);
    this.costTracker = new CostTracker(config.dailyBudgetUsd);
    this.router = new HybridRouter(config);
    this.gemini = new GeminiClient(config);
    this.provider = new UnifiedModelProvider(config);
    this.appNotes = new AppNotesStore(config.dataDir);
    this.recorder = new SkillRecorder(config.dataDir);
    this.traces = new TraceStore(config.dataDir);
  }

  abort(reason = 'external_stop'): void {
    this.aborted = true;
    void this.adapter.updateHUD('stopped', `已中止: ${reason}`);
    void this.adapter.drawOverlay({ kind: 'clear' });
  }

  resetAbort(): void {
    this.aborted = false;
  }

  async executeGoalLoop(
    goal: string,
    opts: {
      mode?: 'act' | 'guide' | 'dry-run';
      maxSteps?: number;
      maxRetriesPerStep?: number;
      settleDelayMs?: number;
      forceVisual?: boolean;
    } = {},
  ): Promise<GoalLoopResult> {
    const start = Date.now();
    const sessionId = `gdl_${crypto.randomBytes(4).toString('hex')}`;
    const mode = opts.mode ?? 'act';
    const maxSteps = Math.max(1, opts.maxSteps ?? this.config.maxStepsPerGoal);
    const maxRetries = Math.max(0, opts.maxRetriesPerStep ?? 2);
    const settleDelayMs = opts.settleDelayMs ?? 120;

    this.aborted = false;
    const steps: GoalExecutionResult[] = [];
    const stepHistory: string[] = [];
    let escalations = 0;
    let l1FailedCount = 0;
    let forceVisual = Boolean(opts.forceVisual);

    for (let stepIdx = 0; stepIdx < maxSteps; stepIdx += 1) {
      if (this.aborted) {
        return {
          sessionId,
          status: 'aborted',
          totalSteps: steps.length,
          escalations,
          steps,
          summary: `Loop aborted after ${steps.length} step(s).`,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      const beforeCtx = await this.adapter.getContext().catch(() => null);
      const beforeSig = beforeCtx ? contextSignature(beforeCtx) : '';

      const res = await this.executeGoal(goal, {
        mode,
        forceVisual,
        l1FailedCount,
        stepHistory,
      });
      steps.push(res);

      // Terminal outcomes stop the loop immediately
      if (
        res.status === 'aborted' ||
        res.status === 'blocked' ||
        res.status === 'needs_confirmation' ||
        res.status === 'escalate_antigravity'
      ) {
        return {
          sessionId,
          status: res.status,
          totalSteps: steps.length,
          escalations,
          steps,
          summary: res.summary,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      if (res.status === 'error') {
        if (l1FailedCount < maxRetries && this.config.privacyMode !== 'ax_only' && this.provider.isConfigured()) {
          l1FailedCount += 1;
          escalations += 1;
          forceVisual = true;
          await this.adapter.updateHUD('thinking', `L1 失败，切换 L2 视觉自愈 (${l1FailedCount}/${maxRetries})`);
          continue;
        }
        return {
          sessionId,
          status: 'error',
          totalSteps: steps.length,
          escalations,
          steps,
          summary: res.summary,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      // Guidance, dry-run, or explicit done completes after rendering/acting
      if (mode === 'guide' || mode === 'dry-run' || res.actionType === 'done') {
        return {
          sessionId,
          status: 'completed',
          totalSteps: steps.length,
          escalations,
          steps,
          summary: res.summary,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      // Post-action verification: check if UI state changed
      if (settleDelayMs > 0) {
        await new Promise((r) => setTimeout(r, settleDelayMs));
      }
      const afterCtx = await this.adapter.getContext().catch(() => null);
      const afterSig = afterCtx ? contextSignature(afterCtx) : '';

      if (beforeSig && afterSig && afterSig !== beforeSig) {
        l1FailedCount = 0;
        forceVisual = false;
        if (res.actionIntent) stepHistory.push(res.actionIntent);
        // Single-target local AX exact match finishes once UI progresses;
        // LLM-planned multi-step workflows continue until the model returns actionType === 'done'.
        if (res.usedLocalExactMatch) {
          return {
            sessionId,
            status: 'completed',
            totalSteps: steps.length,
            escalations,
            steps,
            summary: `Completed in ${steps.length} step(s): ${res.summary}`,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
        continue;
      }

      // No state change detected after an act step -> attempt self-healing escalation
      if (res.tierUsed === 'L1_AX_SEMANTIC' && l1FailedCount < maxRetries) {
        l1FailedCount += 1;
        escalations += 1;
        forceVisual = true;
        await this.adapter.updateHUD('thinking', `界面未变化，尝试 L2 视觉自愈 (${l1FailedCount}/${maxRetries})`);
        continue;
      }

      return {
        sessionId,
        status: 'completed',
        totalSteps: steps.length,
        escalations,
        steps,
        summary: res.summary,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - start,
      };
    }

    return {
      sessionId,
      status: 'max_steps',
      totalSteps: steps.length,
      escalations,
      steps,
      summary: `Reached maxSteps (${maxSteps}) without completion.`,
      estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
      durationMs: Date.now() - start,
    };
  }

  async executeGoal(
    goal: string,
    opts: { mode?: 'act' | 'guide' | 'dry-run'; forceVisual?: boolean; l1FailedCount?: number; stepHistory?: string[] } = {},
  ): Promise<GoalExecutionResult> {
    const start = Date.now();
    const sessionId = `gd_${crypto.randomBytes(4).toString('hex')}`;
    const mode = opts.mode ?? 'act';
    this.aborted = false;

    try {
      await this.adapter.resetAbort();
      const context = await this.adapter.getContext();
      const envelope: ObservationEnvelope = {
        bundleId: context.bundleId,
        windowTitle: context.windowTitle,
        displayWidth: context.displayWidth,
        displayHeight: context.displayHeight,
        capturedAt: Date.now(),
      };

      // Step 1: Route to cheapest appropriate tier
      const route = this.router.selectTier({
        goal,
        context,
        forceVisual: opts.forceVisual,
        l1FailedCount: opts.l1FailedCount,
      });

      if (route.tier === 'L0_DIRECT') {
        return {
          sessionId,
          status: 'escalate_antigravity',
          tierUsed: route.tier,
          summary: `Routed to Antigravity native tools: ${route.reason}`,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      if (this.aborted) {
        return this.abortedResult(sessionId, route.tier, start);
      }

      // Step 2: Produce next action via L1 (AX) or L2 (Visual), injecting Per-App Notes & stepHistory
      const notes = this.config.appNotesEnabled
        ? this.appNotes.getForApp(context.appName, context.bundleId)
        : [];
      const history = opts.stepHistory ?? [];
      let usedLocalExactMatch = false;
      let action: DesktopAction;
      if (route.tier === 'L1_AX_SEMANTIC') {
        const localMatch = history.length === 0 ? findBestAXNode(context.axNodes, goal) : null;
        if (localMatch) {
          usedLocalExactMatch = true;
          action = {
            type: mode === 'guide' || mode === 'dry-run' ? 'annotate' : 'click',
            tier: 'L1_AX_SEMANTIC',
            targetNodeId: localMatch.id,
            targetLabel: localMatch.title || localMatch.role,
            x: localMatch.frame.x + localMatch.frame.width / 2,
            y: localMatch.frame.y + localMatch.frame.height / 2,
            rect: localMatch.frame,
            intent:
              mode === 'dry-run'
                ? `[Dry-Run] Would click "${localMatch.title}"`
                : mode === 'guide'
                  ? `Highlight "${localMatch.title}"`
                  : `Click "${localMatch.title}"`,
            confidence: 0.9,
          };
          this.costTracker.record('L1_AX_SEMANTIC', 0, 0);
        } else if (this.provider.isConfigured()) {
          const planned = await this.provider.planFromAX(goal, context.appName, context.axNodes, notes, history);
          this.costTracker.record('L1_AX_SEMANTIC', planned.inputTokens, planned.outputTokens, planned.modelUsed);
          action = planned.action;
        } else {
          return {
            sessionId,
            status: 'error',
            tierUsed: route.tier,
            summary: `No exact AX match for "${goal}" and no model provider key is configured (switch to Demo mode or add API key in Admin Console).`,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
      } else {
        // L2_VISUAL_CU
        if (this.config.privacyMode === 'ax_only') {
          return {
            sessionId,
            status: 'blocked',
            tierUsed: route.tier,
            summary: 'Visual capture blocked by privacyMode=ax_only.',
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
        if (!this.provider.isConfigured()) {
          return {
            sessionId,
            status: 'error',
            tierUsed: route.tier,
            summary: 'L2 visual grounding requires a configured provider API key or Demo mode.',
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
        const activeWindowOnly = true;
        const frame = await this.adapter.captureFrame({ activeWindowOnly });
        this.frameDiff.check(frame.frameHash);
        const planned = await this.provider.planFromScreenshot(goal, context.appName, frame, notes, history);
        this.costTracker.record('L2_VISUAL_CU', planned.inputTokens, planned.outputTokens, planned.modelUsed);
        action = { ...planned.action };
        // Rescale visual model coordinates from downsampled/cropped frame back to logical screen space
        if (action.x !== undefined && action.y !== undefined) {
          const mapped = mapFrameCoordToScreen(action.x, action.y, frame, context, activeWindowOnly);
          action.x = mapped.x;
          action.y = mapped.y;
        }
      }

      // Step 3: Safety Guard evaluation
      const safety = this.safetyGuard.evaluate({
        context,
        action,
        goal,
        dryRun: mode === 'dry-run',
        budgetExceeded: this.costTracker.getSummary().budgetExceeded,
      });

      if (safety.decision === 'deny') {
        this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', safety.reason);
        return {
          sessionId,
          status: 'blocked',
          tierUsed: action.tier,
          summary: safety.reason,
          safety,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      if (safety.decision === 'ask') {
        await this.adapter.updateHUD('confirming', `需确认: ${action.intent}`);
        if (mode === 'act' && this.adapter.requestConfirm) {
          const approved = await this.adapter.requestConfirm(action.intent, safety.reason, 30);
          if (!approved) {
            this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', `Confirm rejected: ${safety.reason}`);
            return {
              sessionId,
              status: 'blocked',
              tierUsed: action.tier,
              summary: `Rejected by native Confirm card: ${safety.reason}`,
              pendingAction: action,
              safety,
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
            };
          }
        } else {
          this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', safety.reason);
          return {
            sessionId,
            status: 'needs_confirmation',
            tierUsed: action.tier,
            summary: safety.reason,
            pendingAction: action,
            safety,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
      }

      // Step 4: Execute action or render annotation
      if (this.aborted) {
        return this.abortedResult(sessionId, action.tier, start);
      }

      // v0.4.0 Envelope Stale-Coordinate Fence: refuse mutating input if frontmost app changed while thinking
      if (
        mode === 'act' &&
        (action.type === 'click' ||
          action.type === 'double_click' ||
          action.type === 'right_click' ||
          action.type === 'type' ||
          action.type === 'scroll')
      ) {
        const freshCtx = await this.adapter.getContext().catch(() => null);
        if (freshCtx && envelope.bundleId && freshCtx.bundleId && freshCtx.bundleId !== envelope.bundleId) {
          const fenceMsg = `Aborted (stale_envelope_app_changed): active app changed from ${envelope.bundleId} to ${freshCtx.bundleId}`;
          this.logTrace(sessionId, freshCtx, action, safety, Date.now() - start, 'aborted', fenceMsg);
          await this.adapter.updateHUD('stopped', `目标应用已切换 (${envelope.bundleId} → ${freshCtx.bundleId})，已中止防误点`);
          return {
            sessionId,
            status: 'aborted',
            tierUsed: action.tier,
            summary: fenceMsg,
            safety,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
      }

      if (mode === 'dry-run') {
        const previewRect = action.rect ?? (
          action.x !== undefined && action.y !== undefined
            ? { x: action.x - 24, y: action.y - 16, width: 48, height: 32 }
            : undefined
        );
        if (previewRect) {
          await this.adapter.drawOverlay({
            kind: 'highlight',
            rect: previewRect,
            label: `[演练] ${action.intent}`,
            stepNumber: 1,
            colorHex: '#F59E0B',
            durationMs: 6000,
          });
        }
        await this.adapter.updateHUD('guiding', `[演练未点击] ${action.intent}`);
      } else if (mode === 'guide' || action.type === 'annotate') {
        if (action.rect) {
          await this.adapter.drawOverlay({
            kind: 'highlight',
            rect: action.rect,
            label: action.targetLabel ?? goal,
            stepNumber: 1,
            colorHex: '#8B5CF6',
            durationMs: 6000,
          });
        }
        await this.adapter.updateHUD('guiding', `已高亮: ${action.targetLabel ?? goal}`);
      } else if (action.type === 'click' || action.type === 'double_click' || action.type === 'right_click') {
        const x = action.x ?? 0;
        const y = action.y ?? 0;
        await this.adapter.drawOverlay({ kind: 'cursor', toX: x, toY: y, label: action.intent });
        await this.adapter.updateHUD('acting', action.intent, this.costTracker.getSummary().totalEstimatedUsd);
        await this.adapter.click(
          x,
          y,
          action.type === 'right_click' ? 'right' : 'left',
          action.type === 'double_click' ? 2 : 1,
          300,
        );
      } else if (action.type === 'type' && action.text) {
        await this.adapter.typeText(action.text);
      } else if (action.type === 'scroll') {
        await this.adapter.scroll(action.deltaY ?? -120, action.deltaX ?? 0);
      }

      const elapsed = Date.now() - start;
      this.logTrace(sessionId, context, action, safety, elapsed, 'ok');
      return {
        sessionId,
        status: 'completed',
        tierUsed: action.tier,
        actionType: action.type,
        actionIntent: action.intent,
        usedLocalExactMatch,
        summary: `Completed (${action.tier}): ${action.intent}`,
        safety,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: elapsed,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        sessionId,
        status: 'error',
        tierUsed: 'L1_AX_SEMANTIC',
        summary: msg,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - start,
      };
    }
  }

  private abortedResult(sessionId: string, tierUsed: string, start: number): GoalExecutionResult {
    return {
      sessionId,
      status: 'aborted',
      tierUsed,
      summary: 'Execution aborted by emergency stop.',
      estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
      durationMs: Date.now() - start,
    };
  }

  private logTrace(
    sessionId: string,
    context: DesktopContext,
    action: DesktopAction,
    safety: SafetyDecision,
    durationMs: number,
    outcome: TraceEntry['outcome'],
    error?: string,
  ): void {
    this.traces.append({
      id: `tr_${crypto.randomBytes(4).toString('hex')}`,
      sessionId,
      timestamp: new Date().toISOString(),
      appName: context.appName,
      bundleId: context.bundleId,
      windowTitle: context.windowTitle,
      tier: action.tier,
      action,
      safety,
      durationMs,
      outcome,
      error,
    });
  }
}
