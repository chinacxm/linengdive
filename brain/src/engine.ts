import crypto from 'node:crypto';
import type {
  DesktopAction,
  DesktopContext,
  ExecutionMode,
  LinengDiveConfig,
  NativeAdapter,
  ObservationEnvelope,
  SafetyDecision,
  StepPhaseTimings,
  TraceEntry,
} from './types.ts';
import { AppNotesStore } from './app-notes.ts';
import { CostTracker } from './cost-tracker.ts';
import { FrameDiffDetector } from './frame-diff.ts';
import { GeminiClient } from './gemini-client.ts';
import { matchInstantCommand } from './instant.ts';
import { UnifiedModelProvider } from './provider.ts';
import { SkillRecorder } from './recorder.ts';
import {
  HybridRouter,
  buildElementTable,
  findBestAXNode,
  resolveElementFromTable,
} from './router.ts';
import { SafetyDecider } from './safety-decider.ts';
import { SafetyGuard } from './safety-guard.ts';
import { ScreenMemoryStore } from './screen-memory.ts';
import { streamActionsFromTextChunks } from './streaming-planner.ts';
import { TraceStore } from './trace-store.ts';

export interface GoalExecutionResult {
  sessionId: string;
  status: 'completed' | 'needs_confirmation' | 'blocked' | 'escalate_antigravity' | 'aborted' | 'error';
  tierUsed: string;
  summary: string;
  actionType?: DesktopAction['type'];
  actionIntent?: string;
  usedLocalExactMatch?: boolean;
  usedInstantFastPath?: boolean;
  pendingAction?: DesktopAction;
  safety?: SafetyDecision;
  timings?: StepPhaseTimings;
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
  /** Time from loop start to first executed/previewed action (streaming dispatch telemetry). */
  firstActionMs?: number;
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
  readonly safetyDecider: SafetyDecider;
  readonly costTracker: CostTracker;
  readonly router: HybridRouter;
  readonly gemini: GeminiClient;
  readonly provider: UnifiedModelProvider;
  readonly appNotes: AppNotesStore;
  readonly recorder: SkillRecorder;
  readonly traces: TraceStore;
  readonly screenMemory: ScreenMemoryStore;
  readonly frameDiff = new FrameDiffDetector();

  private aborted = false;

  constructor(config: LinengDiveConfig, adapter: NativeAdapter) {
    this.config = config;
    this.adapter = adapter;
    this.safetyGuard = new SafetyGuard(config);
    this.costTracker = new CostTracker(config.dailyBudgetUsd, { dataDir: config.dataDir });
    this.router = new HybridRouter(config);
    this.gemini = new GeminiClient(config);
    this.provider = new UnifiedModelProvider(config);
    this.safetyDecider = new SafetyDecider(config, this.provider);
    this.appNotes = new AppNotesStore(config.dataDir);
    this.recorder = new SkillRecorder(config.dataDir);
    this.traces = new TraceStore(config.dataDir);
    this.screenMemory = new ScreenMemoryStore(config.dataDir);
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
      mode?: ExecutionMode;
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

      // Guidance, dry-run, single-shot instant fast-path, or explicit done completes after rendering/acting
      if (mode === 'guide' || mode === 'dry-run' || res.actionType === 'done' || res.usedInstantFastPath) {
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

      // No state change detected after an act step -> only escalate to L2 visual check when hybrid mode is enabled
      // (prevents blind duplicate L1 clicks in ax_only mode where visual escalation cannot run).
      if (
        this.config.privacyMode === 'hybrid' &&
        res.tierUsed === 'L1_AX_SEMANTIC' &&
        l1FailedCount < maxRetries
      ) {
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
        summary: `[unverified] No UI state change detected after ${steps.length} step(s): ${res.summary}`,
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
    opts: { mode?: ExecutionMode; forceVisual?: boolean; l1FailedCount?: number; stepHistory?: string[] } = {},
  ): Promise<GoalExecutionResult> {
    const start = Date.now();
    const sessionId = `gd_${crypto.randomBytes(4).toString('hex')}`;
    const mode: ExecutionMode = opts.mode ?? 'act';
    this.aborted = false;

    try {
      const tObserve0 = Date.now();
      await this.adapter.resetAbort();
      const context = await this.adapter.getContext();
      const observeMs = Date.now() - tObserve0;

      // Opt-in local redacted time-window memory (never records blacklisted apps, screenshots, or during offlinePrivateMode)
      if (this.config.screenMemoryEnabled && !this.config.offlinePrivateMode) {
        this.screenMemory.record(context, {
          enabled: true,
          blacklist: this.config.appBlacklist,
        });
      }

      const envelope: ObservationEnvelope = {
        bundleId: context.bundleId,
        windowTitle: context.windowTitle,
        displayWidth: context.displayWidth,
        displayHeight: context.displayHeight,
        capturedAt: Date.now(),
      };

      const elementTable = buildElementTable(context.axNodes, 90);
      const history = opts.stepHistory ?? [];
      let usedLocalExactMatch = false;
      let usedInstantFastPath = false;
      let action: DesktopAction;

      const tPlan0 = Date.now();
      const instantAction = history.length === 0 && !opts.forceVisual ? matchInstantCommand(goal) : null;

      if (instantAction) {
        usedInstantFastPath = true;
        action = instantAction;
        this.costTracker.record('L1_AX_SEMANTIC', 0, 0);
      } else {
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
                    : mode === 'background'
                      ? `[Background] Invoke "${localMatch.title}"`
                      : `Click "${localMatch.title}"`,
              confidence: 0.9,
            };
            this.costTracker.record('L1_AX_SEMANTIC', 0, 0);
          } else if (this.provider.isConfigured()) {
            const planned = await this.provider.planFromAX(goal, context.appName, context.axNodes, notes, history);
            this.costTracker.record('L1_AX_SEMANTIC', planned.inputTokens, planned.outputTokens, planned.modelUsed);
            action = { ...planned.action };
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
          const planned = await this.provider.planFromScreenshot(
            goal,
            context.appName,
            frame,
            notes,
            history,
            context.axNodes,
          );
          this.costTracker.record('L2_VISUAL_CU', planned.inputTokens, planned.outputTokens, planned.modelUsed);
          action = { ...planned.action };
          // Rescale visual model coordinates from downsampled/cropped frame back to logical screen space
          if (action.x !== undefined && action.y !== undefined) {
            const mapped = mapFrameCoordToScreen(action.x, action.y, frame, context, activeWindowOnly);
            action.x = mapped.x;
            action.y = mapped.y;
          }
        }
      }

      // Snap `#1..#N` targetIndex / targetNodeId deterministically to exact AX element center & frame
      const resolvedEl = resolveElementFromTable(elementTable, action);
      if (resolvedEl) {
        action = {
          ...action,
          targetIndex: resolvedEl.index,
          targetNodeId: resolvedEl.id,
          targetLabel: action.targetLabel || resolvedEl.title,
          x: resolvedEl.cx,
          y: resolvedEl.cy,
          rect: resolvedEl.frame,
        };
      }
      const planMs = Date.now() - tPlan0;

      // Step 3: Deterministic SafetyGuard + Optional Secondary AI SafetyDecider
      const tSafety0 = Date.now();
      let safety = this.safetyGuard.evaluate({
        context,
        action,
        goal,
        dryRun: mode === 'dry-run',
        budgetExceeded: this.costTracker.getSummary().budgetExceeded,
      });
      safety = await this.safetyDecider.review({
        baseDecision: safety,
        context,
        action,
        goal,
        dryRun: mode === 'dry-run',
      });
      const safetyMs = Date.now() - tSafety0;

      if (safety.decision === 'deny') {
        const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: 0 };
        this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', safety.reason, mode, timings);
        return {
          sessionId,
          status: 'blocked',
          tierUsed: action.tier,
          summary: safety.reason,
          safety,
          timings,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
        };
      }

      if (safety.decision === 'ask') {
        await this.adapter.updateHUD('confirming', `需确认: ${action.intent}`);
        if ((mode === 'act' || mode === 'background') && this.adapter.requestConfirm) {
          const approved = await this.adapter.requestConfirm(action.intent, safety.reason, 30);
          if (!approved) {
            const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: 0 };
            this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', `Confirm rejected: ${safety.reason}`, mode, timings);
            return {
              sessionId,
              status: 'blocked',
              tierUsed: action.tier,
              summary: `Rejected by native Confirm card: ${safety.reason}`,
              pendingAction: action,
              safety,
              timings,
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
            };
          }
        } else {
          const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: 0 };
          this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', safety.reason, mode, timings);
          return {
            sessionId,
            status: 'needs_confirmation',
            tierUsed: action.tier,
            summary: safety.reason,
            pendingAction: action,
            safety,
            timings,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
      }

      // Step 4: Execute action or render annotation
      if (this.aborted) {
        return this.abortedResult(sessionId, action.tier, start);
      }

      const tAct0 = Date.now();

      // v0.4.0 Envelope Stale-Coordinate Fence: fail-closed if context refresh fails or frontmost app/window changed while thinking
      if (
        (mode === 'act' || mode === 'background') &&
        (action.type === 'click' ||
          action.type === 'double_click' ||
          action.type === 'right_click' ||
          action.type === 'type' ||
          action.type === 'scroll' ||
          action.type === 'hotkey')
      ) {
        const freshCtx = await this.adapter.getContext().catch(() => null);
        const contextUnavailable = !freshCtx;
        const appChanged = Boolean(
          freshCtx && envelope.bundleId && freshCtx.bundleId && freshCtx.bundleId !== envelope.bundleId,
        );
        const windowChanged = Boolean(
          freshCtx &&
            !appChanged &&
            envelope.windowTitle &&
            freshCtx.windowTitle &&
            freshCtx.windowTitle !== envelope.windowTitle,
        );
        if (contextUnavailable || appChanged || windowChanged) {
          const fenceReason = contextUnavailable
            ? 'stale_envelope_context_unavailable'
            : appChanged
              ? 'stale_envelope_app_changed'
              : 'stale_envelope_window_changed';
          const fenceMsg = contextUnavailable
            ? `Aborted (${fenceReason}): failed to refresh foreground context before dispatch`
            : appChanged
              ? `Aborted (${fenceReason}): active app changed from ${envelope.bundleId} to ${freshCtx!.bundleId}`
              : `Aborted (${fenceReason}): active window changed from "${envelope.windowTitle}" to "${freshCtx!.windowTitle}"`;
          const hudMsg = contextUnavailable
            ? '无法确认当前前台窗口，已中止防误点'
            : appChanged
              ? `目标应用已切换 (${envelope.bundleId} → ${freshCtx!.bundleId})，已中止防误点`
              : `目标窗口已切换 (${envelope.windowTitle} → ${freshCtx!.windowTitle})，已中止防误点`;
          const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: Date.now() - tAct0 };
          this.logTrace(sessionId, freshCtx ?? context, action, safety, Date.now() - start, 'aborted', fenceMsg, mode, timings);
          await this.adapter.updateHUD('stopped', hudMsg);
          return {
            sessionId,
            status: 'aborted',
            tierUsed: action.tier,
            summary: fenceMsg,
            safety,
            timings,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
      }

      if (mode === 'dry-run') {
        const previewRect = action.rect ?? (
          action.x !== undefined && action.y !== undefined
            ? { x: action.x - 24, y: action.y - 16, width: 48, height: 32 }
            : context.windowFrame ?? {
                x: Math.round(context.displayWidth / 2 - 120),
                y: Math.round(context.displayHeight / 2 - 28),
                width: 240,
                height: 56,
              }
        );
        await this.adapter.drawOverlay({
          kind: 'highlight',
          rect: previewRect,
          label: `[演练] ${action.intent}`,
          stepNumber: 1,
          colorHex: '#F59E0B',
          durationMs: 6000,
        });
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
      } else if (mode === 'background') {
        // v0.6.0 Zero-Pointer-Takeover Background Mode: NEVER move the physical mouse cursor!
        if (action.type === 'click' || action.type === 'double_click') {
          const canInvoke = Boolean(this.adapter.performBackgroundAction && (action.targetNodeId || action.targetLabel));
          const ok = canInvoke
            ? await this.adapter.performBackgroundAction!({
                nodeId: action.targetNodeId,
                role: resolvedEl?.role,
                title: action.targetLabel ?? resolvedEl?.title,
                actionKind: 'click',
              })
            : false;
          if (!ok) {
            const bgErr = 'Background mode requires an actionable accessibility element (physical mouse movement is disabled; switch to act mode for raw pixel clicks).';
            const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: Date.now() - tAct0 };
            this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', bgErr, mode, timings);
            return {
              sessionId,
              status: 'blocked',
              tierUsed: action.tier,
              summary: bgErr,
              safety,
              timings,
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
            };
          }
          if (this.config.virtualCursorEnabled !== false && (action.x !== undefined || resolvedEl?.frame)) {
            const vx = action.x ?? Math.round((resolvedEl!.frame.x) + resolvedEl!.frame.width / 2);
            const vy = action.y ?? Math.round((resolvedEl!.frame.y) + resolvedEl!.frame.height / 2);
            await this.adapter.drawOverlay({ kind: 'cursor', toX: vx, toY: vy, label: action.targetLabel ?? action.intent });
          }
          await this.adapter.updateHUD('acting', `[后台免抢鼠标] ${action.intent}`, this.costTracker.getSummary().totalEstimatedUsd);
        } else if (action.type === 'type' && action.text) {
          const ok = this.adapter.performBackgroundAction
            ? await this.adapter.performBackgroundAction({
                nodeId: action.targetNodeId,
                role: resolvedEl?.role,
                title: action.targetLabel ?? resolvedEl?.title,
                actionKind: 'type',
                text: action.text,
              })
            : false;
          if (!ok) {
            const bgErr = 'Background typing requires an accessibility editable value field (switch to act mode for simulated keystrokes).';
            const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: Date.now() - tAct0 };
            this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', bgErr, mode, timings);
            return {
              sessionId,
              status: 'blocked',
              tierUsed: action.tier,
              summary: bgErr,
              safety,
              timings,
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
            };
          }
          await this.adapter.updateHUD('acting', `[后台填入] ${action.intent}`, this.costTracker.getSummary().totalEstimatedUsd);
        } else if (action.type === 'right_click') {
          const bgErr = 'Background mode does not move the mouse for right_click; switch to act mode.';
          const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: Date.now() - tAct0 };
          this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', bgErr, mode, timings);
          return {
            sessionId,
            status: 'blocked',
            tierUsed: action.tier,
            summary: bgErr,
            safety,
            timings,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        } else if (action.type === 'scroll') {
          await this.adapter.scroll(action.deltaY ?? -120, action.deltaX ?? 0);
        } else if (action.type === 'hotkey' && action.keys?.length) {
          if (!this.adapter.pressHotkey) {
            throw new Error('Current platform adapter does not support hotkey synthesis.');
          }
          await this.adapter.pressHotkey(action.keys);
        } else if (action.type === 'open_app' && action.appName) {
          if (!this.adapter.openApp) {
            throw new Error('Current platform adapter does not support openApp.');
          }
          const ok = await this.adapter.openApp(action.appName);
          if (!ok) {
            throw new Error(`Failed to open application: ${action.appName}`);
          }
        }
      } else if (action.type === 'click' || action.type === 'double_click' || action.type === 'right_click') {
        if (
          typeof action.x !== 'number' ||
          typeof action.y !== 'number' ||
          !Number.isFinite(action.x) ||
          !Number.isFinite(action.y)
        ) {
          const coordErr = 'Refused click without valid resolved target coordinates (never falls back to 0,0).';
          const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: Date.now() - tAct0 };
          this.logTrace(sessionId, context, action, safety, Date.now() - start, 'blocked', coordErr, mode, timings);
          return {
            sessionId,
            status: 'blocked',
            tierUsed: action.tier,
            summary: coordErr,
            safety,
            timings,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
          };
        }
        const x = action.x;
        const y = action.y;
        if (this.config.virtualCursorEnabled !== false) {
          await this.adapter.drawOverlay({ kind: 'cursor', toX: x, toY: y, label: action.intent });
        }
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
      } else if (action.type === 'hotkey' && action.keys?.length) {
        if (!this.adapter.pressHotkey) {
          throw new Error('Current platform adapter does not support hotkey synthesis.');
        }
        await this.adapter.pressHotkey(action.keys);
      } else if (action.type === 'open_app' && action.appName) {
        if (!this.adapter.openApp) {
          throw new Error('Current platform adapter does not support openApp.');
        }
        const ok = await this.adapter.openApp(action.appName);
        if (!ok) {
          throw new Error(`Failed to open application: ${action.appName}`);
        }
      }

      const actMs = Date.now() - tAct0;
      const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs };
      const elapsed = Date.now() - start;
      this.logTrace(sessionId, context, action, safety, elapsed, 'ok', undefined, mode, timings);
      return {
        sessionId,
        status: 'completed',
        tierUsed: action.tier,
        actionType: action.type,
        actionIntent: action.intent,
        usedLocalExactMatch,
        usedInstantFastPath,
        summary: `Completed (${action.tier}): ${action.intent}`,
        safety,
        timings,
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

  /**
   * v0.7.0 Line-by-Line Streaming Action Dispatcher.
   * Executes each streamed NDJSON action line immediately as it arrives from the model
   * (overlapping safety review & execution with subsequent token generation) while enforcing
   * #1..#N element snapping, SafetyGuard + AI SafetyDecider, and ObservationEnvelope fencing.
   */
  async executeStreamingPlan(
    goal: string,
    source: AsyncIterable<string | DesktopAction>,
    opts: { mode?: ExecutionMode; maxSteps?: number } = {},
  ): Promise<GoalLoopResult> {
    const start = Date.now();
    const sessionId = `gds_${crypto.randomBytes(4).toString('hex')}`;
    const mode: ExecutionMode = opts.mode ?? 'act';
    const maxSteps = Math.max(1, opts.maxSteps ?? this.config.maxStepsPerGoal);
    this.aborted = false;

    const steps: GoalExecutionResult[] = [];
    let firstActionMs: number | undefined;

    await this.adapter.resetAbort();
    const tObs0 = Date.now();
    const initialCtx = await this.adapter.getContext();
    const initialObserveMs = Date.now() - tObs0;
    const envelope: ObservationEnvelope = {
      bundleId: initialCtx.bundleId,
      windowTitle: initialCtx.windowTitle,
      displayWidth: initialCtx.displayWidth,
      displayHeight: initialCtx.displayHeight,
      capturedAt: Date.now(),
    };
    const elementTable = buildElementTable(initialCtx.axNodes, 90);

    async function* normalizeStream(
      input: AsyncIterable<string | DesktopAction>,
    ): AsyncGenerator<DesktopAction> {
      const textBuffer: string[] = [];
      for await (const item of input) {
        if (typeof item === 'string') {
          textBuffer.push(item);
          if (item.includes('\n')) {
            const joined = textBuffer.splice(0).join('');
            const lastNl = joined.lastIndexOf('\n');
            const complete = joined.slice(0, lastNl + 1);
            const tail = joined.slice(lastNl + 1);
            if (tail) textBuffer.push(tail);
            async function* singleChunk() {
              yield complete;
            }
            for await (const act of streamActionsFromTextChunks(singleChunk())) {
              yield act;
            }
          }
        } else {
          yield item;
        }
      }
      if (textBuffer.length > 0) {
        const rest = textBuffer.join('');
        async function* tailChunk() {
          yield rest;
        }
        for await (const act of streamActionsFromTextChunks(tailChunk())) {
          yield act;
        }
      }
    }

    for await (const rawAction of normalizeStream(source)) {
      if (this.aborted) {
        return {
          sessionId,
          status: 'aborted',
          totalSteps: steps.length,
          escalations: 0,
          steps,
          summary: `Streaming plan aborted after ${steps.length} step(s).`,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
          firstActionMs,
        };
      }
      if (steps.length >= maxSteps) {
        return {
          sessionId,
          status: 'max_steps',
          totalSteps: steps.length,
          escalations: 0,
          steps,
          summary: `Streaming plan reached maxSteps (${maxSteps}).`,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
          firstActionMs,
        };
      }

      const stepStart = Date.now();
      const observeMs = steps.length === 0 ? initialObserveMs : 0;
      const planMs = Math.max(0, stepStart - start);

      let action: DesktopAction = { ...rawAction };
      const resolvedEl = resolveElementFromTable(elementTable, action);
      if (resolvedEl) {
        action = {
          ...action,
          targetIndex: resolvedEl.index,
          targetNodeId: resolvedEl.id,
          targetLabel: action.targetLabel || resolvedEl.title,
          x: resolvedEl.cx,
          y: resolvedEl.cy,
          rect: resolvedEl.frame,
        };
      }

      if (action.type === 'done') {
        const timings: StepPhaseTimings = { observeMs, planMs, safetyMs: 0, actMs: 0 };
        const okSafety: SafetyDecision = { decision: 'allow', reason: 'Stream completed.' };
        this.logTrace(sessionId, initialCtx, action, okSafety, Date.now() - stepStart, 'ok', undefined, mode, timings);
        steps.push({
          sessionId,
          status: 'completed',
          tierUsed: action.tier,
          actionType: 'done',
          actionIntent: action.intent,
          summary: `Completed (stream): ${action.intent}`,
          safety: okSafety,
          timings,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - stepStart,
        });
        return {
          sessionId,
          status: 'completed',
          totalSteps: steps.length,
          escalations: 0,
          steps,
          summary: `Streaming plan completed in ${steps.length} step(s): ${action.intent}`,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
          firstActionMs,
        };
      }

      const tSafe0 = Date.now();
      let safety = this.safetyGuard.evaluate({
        context: initialCtx,
        action,
        goal,
        dryRun: mode === 'dry-run',
        budgetExceeded: this.costTracker.getSummary().budgetExceeded,
      });
      safety = await this.safetyDecider.review({
        baseDecision: safety,
        context: initialCtx,
        action,
        goal,
        dryRun: mode === 'dry-run',
      });
      const safetyMs = Date.now() - tSafe0;

      if (safety.decision === 'deny') {
        const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: 0 };
        this.logTrace(sessionId, initialCtx, action, safety, Date.now() - stepStart, 'blocked', safety.reason, mode, timings);
        steps.push({
          sessionId,
          status: 'blocked',
          tierUsed: action.tier,
          actionType: action.type,
          actionIntent: action.intent,
          summary: safety.reason,
          safety,
          timings,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - stepStart,
        });
        return {
          sessionId,
          status: 'blocked',
          totalSteps: steps.length,
          escalations: 0,
          steps,
          summary: safety.reason,
          estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
          durationMs: Date.now() - start,
          firstActionMs,
        };
      }

      if (safety.decision === 'ask') {
        await this.adapter.updateHUD('confirming', `需确认: ${action.intent}`);
        if ((mode === 'act' || mode === 'background') && this.adapter.requestConfirm) {
          const approved = await this.adapter.requestConfirm(action.intent, safety.reason, 30);
          if (!approved) {
            const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: 0 };
            this.logTrace(sessionId, initialCtx, action, safety, Date.now() - stepStart, 'blocked', `Confirm rejected: ${safety.reason}`, mode, timings);
            return {
              sessionId,
              status: 'blocked',
              totalSteps: steps.length + 1,
              escalations: 0,
              steps,
              summary: `Rejected by native Confirm card: ${safety.reason}`,
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
              firstActionMs,
            };
          }
        } else {
          const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: 0 };
          this.logTrace(sessionId, initialCtx, action, safety, Date.now() - stepStart, 'blocked', safety.reason, mode, timings);
          steps.push({
            sessionId,
            status: 'needs_confirmation',
            tierUsed: action.tier,
            actionType: action.type,
            actionIntent: action.intent,
            summary: safety.reason,
            pendingAction: action,
            safety,
            timings,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - stepStart,
          });
          return {
            sessionId,
            status: 'needs_confirmation',
            totalSteps: steps.length,
            escalations: 0,
            steps,
            summary: safety.reason,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
            firstActionMs,
          };
        }
      }

      const tAct0 = Date.now();
      if (
        (mode === 'act' || mode === 'background') &&
        (action.type === 'click' ||
          action.type === 'double_click' ||
          action.type === 'right_click' ||
          action.type === 'type' ||
          action.type === 'scroll' ||
          action.type === 'hotkey')
      ) {
        const freshCtx = await this.adapter.getContext().catch(() => null);
        const contextUnavailable = !freshCtx;
        const appChanged = Boolean(
          freshCtx && envelope.bundleId && freshCtx.bundleId && freshCtx.bundleId !== envelope.bundleId,
        );
        const windowChanged = Boolean(
          freshCtx &&
            !appChanged &&
            envelope.windowTitle &&
            freshCtx.windowTitle &&
            freshCtx.windowTitle !== envelope.windowTitle,
        );
        if (contextUnavailable || appChanged || windowChanged) {
          const fenceReason = contextUnavailable
            ? 'stale_envelope_context_unavailable'
            : appChanged
              ? 'stale_envelope_app_changed'
              : 'stale_envelope_window_changed';
          const fenceMsg = contextUnavailable
            ? `Aborted (${fenceReason}): failed to refresh foreground context before dispatch`
            : appChanged
              ? `Aborted (${fenceReason}): active app changed from ${envelope.bundleId} to ${freshCtx!.bundleId}`
              : `Aborted (${fenceReason}): active window changed from "${envelope.windowTitle}" to "${freshCtx!.windowTitle}"`;
          const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs: Date.now() - tAct0 };
          this.logTrace(sessionId, freshCtx ?? initialCtx, action, safety, Date.now() - stepStart, 'aborted', fenceMsg, mode, timings);
          return {
            sessionId,
            status: 'aborted',
            totalSteps: steps.length + 1,
            escalations: 0,
            steps,
            summary: fenceMsg,
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
            firstActionMs,
          };
        }
      }

      if (firstActionMs === undefined) {
        firstActionMs = Date.now() - start;
      }

      if (mode === 'dry-run') {
        const previewRect = action.rect ?? initialCtx.windowFrame ?? { x: 100, y: 100, width: 120, height: 40 };
        await this.adapter.drawOverlay({
          kind: 'highlight',
          rect: previewRect,
          label: `[演练] ${action.intent}`,
          stepNumber: steps.length + 1,
          colorHex: '#F59E0B',
          durationMs: 4000,
        });
      } else if (mode === 'guide' || action.type === 'annotate') {
        if (action.rect) {
          await this.adapter.drawOverlay({
            kind: 'highlight',
            rect: action.rect,
            label: action.targetLabel ?? action.intent,
            stepNumber: steps.length + 1,
            colorHex: '#8B5CF6',
            durationMs: 4000,
          });
        }
      } else if (mode === 'background') {
        if (action.type === 'click' || action.type === 'double_click') {
          const ok = this.adapter.performBackgroundAction
            ? await this.adapter.performBackgroundAction({
                nodeId: action.targetNodeId,
                role: resolvedEl?.role,
                title: action.targetLabel ?? resolvedEl?.title,
                actionKind: 'click',
              })
            : false;
          if (!ok) {
            const bgErr = 'Background streaming action requires an actionable accessibility element (physical mouse movement disabled).';
            return {
              sessionId,
              status: 'blocked',
              totalSteps: steps.length + 1,
              escalations: 0,
              steps,
              summary: bgErr,
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
              firstActionMs,
            };
          }
        } else if (action.type === 'type' && action.text) {
          const ok = this.adapter.performBackgroundAction
            ? await this.adapter.performBackgroundAction({
                nodeId: action.targetNodeId,
                role: resolvedEl?.role,
                title: action.targetLabel ?? resolvedEl?.title,
                actionKind: 'type',
                text: action.text,
              })
            : false;
          if (!ok) {
            return {
              sessionId,
              status: 'blocked',
              totalSteps: steps.length + 1,
              escalations: 0,
              steps,
              summary: 'Background streaming type requires an accessible editable field.',
              estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
              durationMs: Date.now() - start,
              firstActionMs,
            };
          }
        } else if (action.type === 'scroll') {
          await this.adapter.scroll(action.deltaY ?? -120, action.deltaX ?? 0);
        } else if (action.type === 'hotkey' && action.keys?.length && this.adapter.pressHotkey) {
          await this.adapter.pressHotkey(action.keys);
        } else if (action.type === 'open_app' && action.appName && this.adapter.openApp) {
          await this.adapter.openApp(action.appName);
        }
      } else if (action.type === 'click' || action.type === 'double_click' || action.type === 'right_click') {
        if (
          typeof action.x !== 'number' ||
          typeof action.y !== 'number' ||
          !Number.isFinite(action.x) ||
          !Number.isFinite(action.y)
        ) {
          return {
            sessionId,
            status: 'blocked',
            totalSteps: steps.length,
            escalations: 0,
            steps,
            summary: 'Refused streaming click without valid resolved target coordinates (never falls back to 0,0).',
            estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
            durationMs: Date.now() - start,
            firstActionMs,
          };
        }
        await this.adapter.click(
          action.x,
          action.y,
          action.type === 'right_click' ? 'right' : 'left',
          action.type === 'double_click' ? 2 : 1,
          300,
        );
      } else if (action.type === 'type' && action.text) {
        await this.adapter.typeText(action.text);
      } else if (action.type === 'scroll') {
        await this.adapter.scroll(action.deltaY ?? -120, action.deltaX ?? 0);
      } else if (action.type === 'hotkey' && action.keys?.length && this.adapter.pressHotkey) {
        await this.adapter.pressHotkey(action.keys);
      } else if (action.type === 'open_app' && action.appName && this.adapter.openApp) {
        await this.adapter.openApp(action.appName);
      }

      const actMs = Date.now() - tAct0;
      const timings: StepPhaseTimings = { observeMs, planMs, safetyMs, actMs };
      this.logTrace(sessionId, initialCtx, action, safety, Date.now() - stepStart, 'ok', undefined, mode, timings);
      steps.push({
        sessionId,
        status: 'completed',
        tierUsed: action.tier,
        actionType: action.type,
        actionIntent: action.intent,
        summary: `Completed (stream): ${action.intent}`,
        safety,
        timings,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - stepStart,
      });
    }

    return {
      sessionId,
      status: 'completed',
      totalSteps: steps.length,
      escalations: 0,
      steps,
      summary: `Streaming plan finished (${steps.length} step(s)).`,
      estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
      durationMs: Date.now() - start,
      firstActionMs,
    };
  }

  /**
   * agent-desktop style model-free AX element snapshot returning deterministic `#1..#N` refs as JSON.
   * Zero LLM calls, zero screenshots, and fail-closed on blacklisted privacy apps.
   */
  async snapshotRefs(maxItems = 90): Promise<{
    ok: boolean;
    blocked?: boolean;
    error?: string;
    appName: string;
    bundleId: string;
    windowTitle: string;
    displayWidth: number;
    displayHeight: number;
    capturedAt: string;
    refs: Array<{
      ref: number;
      id: string;
      role: string;
      title: string;
      cx: number;
      cy: number;
      frame: { x: number; y: number; width: number; height: number };
    }>;
    privacyNotice: string;
  }> {
    const context = await this.adapter.getContext();
    const bid = (context.bundleId || '').trim().toLowerCase();
    const app = (context.appName || '').trim().toLowerCase();
    const isBlacklisted = this.config.appBlacklist.some((rule) => {
      const r = rule.trim().toLowerCase();
      return r && (bid === r || app === r || (bid && bid.includes(r)) || (app && app.includes(r)));
    });
    if (isBlacklisted) {
      return {
        ok: false,
        blocked: true,
        error: `Snapshot blocked: app "${context.appName}" (${context.bundleId}) is in privacy blacklist.`,
        appName: context.appName,
        bundleId: context.bundleId,
        windowTitle: '',
        displayWidth: context.displayWidth,
        displayHeight: context.displayHeight,
        capturedAt: new Date().toISOString(),
        refs: [],
        privacyNotice: 'Accessibility snapshots contain desktop content; keep them out of public logs.',
      };
    }
    const table = buildElementTable(context.axNodes, maxItems);
    return {
      ok: true,
      appName: context.appName,
      bundleId: context.bundleId,
      windowTitle: context.windowTitle,
      displayWidth: context.displayWidth,
      displayHeight: context.displayHeight,
      capturedAt: new Date().toISOString(),
      refs: table.map((e) => ({
        ref: e.index,
        id: e.id,
        role: e.role,
        title: e.title,
        cx: e.cx,
        cy: e.cy,
        frame: e.frame,
      })),
      privacyNotice: 'Accessibility snapshots contain desktop content; keep them out of public logs.',
    };
  }

  /**
   * agent-desktop style model-free action targeting a deterministic AX element ref (`#1..#N` or node id).
   * Inherits SafetyGuard, SafetyDecider, ObservationEnvelope, virtual AI cursor, and trace redaction.
   */
  async actOnRef(params: {
    ref: number | string;
    action?: 'click' | 'double_click' | 'right_click' | 'type' | 'guide';
    text?: string;
    mode?: ExecutionMode;
    expectedBundleId?: string;
    expectedWindowTitle?: string;
  }): Promise<GoalLoopResult> {
    const start = Date.now();
    const sessionId = `ref_${crypto.randomBytes(4).toString('hex')}`;
    const actionKind = params.action ?? 'click';
    const mode: ExecutionMode = actionKind === 'guide' ? 'guide' : (params.mode ?? 'background');
    const context = await this.adapter.getContext();

    if (params.expectedBundleId && context.bundleId && context.bundleId !== params.expectedBundleId) {
      return {
        sessionId,
        status: 'aborted',
        totalSteps: 0,
        escalations: 0,
        steps: [],
        summary: `Aborted (stale_ref_app_changed): expected ${params.expectedBundleId}, active ${context.bundleId}`,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - start,
      };
    }
    if (params.expectedWindowTitle && context.windowTitle && context.windowTitle !== params.expectedWindowTitle) {
      return {
        sessionId,
        status: 'aborted',
        totalSteps: 0,
        escalations: 0,
        steps: [],
        summary: `Aborted (stale_ref_window_changed): expected "${params.expectedWindowTitle}", active "${context.windowTitle}"`,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - start,
      };
    }

    const table = buildElementTable(context.axNodes, 200);
    const refInput =
      typeof params.ref === 'number'
        ? { targetIndex: params.ref }
        : /^\#?\d+$/.test(params.ref.trim())
          ? { targetIndex: Number(params.ref.trim().replace(/^#/, '')) }
          : { targetNodeId: params.ref.trim() };
    const el = resolveElementFromTable(table, refInput);
    if (!el) {
      return {
        sessionId,
        status: 'blocked',
        totalSteps: 0,
        escalations: 0,
        steps: [],
        summary: `Ref "${String(params.ref)}" not found in active accessibility snapshot (refusing blind click).`,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - start,
      };
    }

    if (actionKind === 'guide') {
      await this.adapter.drawOverlay({
        kind: 'highlight',
        rect: el.frame,
        label: el.title,
        stepNumber: el.index,
        colorHex: '#0EA5E9',
        durationMs: 4500,
      });
      return {
        sessionId,
        status: 'completed',
        totalSteps: 1,
        escalations: 0,
        steps: [],
        summary: `Highlighted ref #${el.index} "${el.title}"`,
        estimatedUsd: this.costTracker.getSummary().totalEstimatedUsd,
        durationMs: Date.now() - start,
      };
    }

    const actionPayload: DesktopAction = {
      type: actionKind,
      tier: 'L1_AX_SEMANTIC',
      targetIndex: el.index,
      targetNodeId: el.id,
      targetLabel: el.title,
      x: el.cx,
      y: el.cy,
      rect: el.frame,
      text: actionKind === 'type' ? (params.text ?? '') : undefined,
      intent: `${actionKind} ref #${el.index} "${el.title}"`,
      confidence: 1,
    };

    return this.executeStreamingPlan(
      actionPayload.intent,
      (async function* () {
        yield `${JSON.stringify(actionPayload)}\n`;
      })(),
      { mode },
    );
  }

  async replaySkill(
    idOrName: string,
    params: Record<string, string> = {},
    opts: { mode?: ExecutionMode } = {},
  ): Promise<{
    found: boolean;
    skill?: string;
    status: 'completed' | 'missing_param' | 'blocked' | 'needs_confirmation' | 'aborted' | 'error';
    summary: string;
    steps: GoalExecutionResult[];
  }> {
    const skill = this.recorder.getSkill(idOrName);
    if (!skill) {
      return { found: false, status: 'error', summary: `Skill not found: ${idOrName}`, steps: [] };
    }
    for (const required of skill.parameters) {
      if (params[required] === undefined || params[required] === '') {
        return {
          found: true,
          skill: skill.name,
          status: 'missing_param',
          summary: `Missing required skill parameter: ${required}`,
          steps: [],
        };
      }
    }

    const mode = opts.mode ?? 'act';
    const steps: GoalExecutionResult[] = [];
    for (const step of skill.steps) {
      if (step.actionType === 'type' && step.textParam) {
        const text = step.textParam.replace(/\$\{([a-zA-Z0-9_]+)\}/g, (_m, k: string) => String(params[k] ?? ''));
        const res = await this.executeStreamingPlan(
          step.titleTemplate || `type ${step.order}`,
          (async function* () {
            yield `${JSON.stringify({
              type: 'type',
              tier: 'L0_DIRECT',
              text,
              targetLabel: step.titleTemplate || undefined,
              intent: `Replay step ${step.order}: type into ${step.titleTemplate || 'focused field'}`,
              confidence: 1,
            })}\n`;
          })(),
          { mode },
        );
        const mapped: GoalExecutionResult = res.steps[0] ?? {
          sessionId: res.sessionId,
          status: res.status === 'max_steps' ? 'error' : res.status,
          tierUsed: 'L0_DIRECT',
          summary: res.summary,
          estimatedUsd: res.estimatedUsd,
          durationMs: res.durationMs,
        };
        steps.push(mapped);
        if (mapped.status !== 'completed') {
          return {
            found: true,
            skill: skill.name,
            status: mapped.status === 'escalate_antigravity' ? 'error' : mapped.status,
            summary: mapped.summary,
            steps,
          };
        }
        continue;
      }

      const r = await this.executeGoal(step.titleTemplate, { mode });
      if (r.status !== 'completed' && step.fallbackNormalizedCoord) {
        const ctx = await this.adapter.getContext().catch(() => null);
        const nx = step.fallbackNormalizedCoord.x;
        const ny = step.fallbackNormalizedCoord.y;
        if (ctx && Number.isFinite(nx) && Number.isFinite(ny) && nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
          const fx = Math.round(nx * ctx.displayWidth);
          const fy = Math.round(ny * ctx.displayHeight);
          const fbRes = await this.executeStreamingPlan(
            step.titleTemplate || `click ${step.order}`,
            (async function* () {
              yield `${JSON.stringify({
                type: 'click',
                tier: 'L1_AX_SEMANTIC',
                x: fx,
                y: fy,
                targetLabel: step.titleTemplate || undefined,
                intent: `Replay fallback step ${step.order}: ${step.titleTemplate}`,
                confidence: 0.7,
              })}\n`;
            })(),
            { mode },
          );
          const mappedFb: GoalExecutionResult = fbRes.steps[0] ?? {
            sessionId: fbRes.sessionId,
            status: fbRes.status === 'max_steps' ? 'error' : fbRes.status,
            tierUsed: 'L1_AX_SEMANTIC',
            summary: fbRes.summary,
            estimatedUsd: fbRes.estimatedUsd,
            durationMs: fbRes.durationMs,
          };
          steps.push(mappedFb);
          if (mappedFb.status !== 'completed') {
            return {
              found: true,
              skill: skill.name,
              status: mappedFb.status === 'escalate_antigravity' ? 'error' : mappedFb.status,
              summary: mappedFb.summary,
              steps,
            };
          }
          continue;
        }
      }

      steps.push(r);
      if (r.status !== 'completed') {
        return {
          found: true,
          skill: skill.name,
          status: r.status === 'escalate_antigravity' ? 'error' : r.status,
          summary: r.summary,
          steps,
        };
      }
    }

    return {
      found: true,
      skill: skill.name,
      status: 'completed',
      summary: `Replayed ${skill.name} (${steps.length}/${skill.steps.length})`,
      steps,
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
    mode?: ExecutionMode,
    timings?: StepPhaseTimings,
  ): void {
    const sanitizedAction: DesktopAction =
      typeof action.text === 'string' && action.text.length > 0
        ? { ...action, text: `[REDACTED_INPUT len=${action.text.length}]` }
        : action;
    this.traces.append({
      id: `tr_${crypto.randomBytes(4).toString('hex')}`,
      sessionId,
      timestamp: new Date().toISOString(),
      appName: context.appName,
      bundleId: context.bundleId,
      windowTitle: context.windowTitle,
      tier: action.tier,
      mode,
      action: sanitizedAction,
      safety,
      durationMs,
      timings,
      outcome,
      error,
    });
  }
}
