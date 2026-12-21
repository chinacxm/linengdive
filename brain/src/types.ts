export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AXNode {
  id: string;
  role: string;
  title: string;
  value?: string | null;
  description?: string | null;
  enabled: boolean;
  focused: boolean;
  frame: Rect;
  children: AXNode[];
}

export interface DesktopContext {
  appName: string;
  bundleId: string;
  pid: number;
  windowTitle: string;
  windowFrame?: Rect | null;
  displayWidth: number;
  displayHeight: number;
  axNodes: AXNode[];
  nodeCount: number;
  extractDurationMs: number;
}

export interface CaptureFrame {
  jpegBase64: string;
  width: number;
  height: number;
  sourceRect?: Rect;
  byteSize: number;
  frameHash: string;
  excludedBundleIds: string[];
}

export type GroundingTier = 'L0_DIRECT' | 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU' | 'LIVE_VOICE';

export type ActionType =
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'type'
  | 'scroll'
  | 'hotkey'
  | 'annotate'
  | 'shell_hint'
  | 'done';

export interface DesktopAction {
  type: ActionType;
  tier: GroundingTier;
  x?: number;
  y?: number;
  text?: string;
  deltaX?: number;
  deltaY?: number;
  keys?: string[];
  targetNodeId?: string;
  targetLabel?: string;
  rect?: Rect;
  intent: string;
  confidence: number;
}

export interface SafetyDecision {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  matchedRule?: string;
}

export interface CostUsage {
  tier: GroundingTier;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
  timestamp: string;
}

export interface CostSummary {
  totalEstimatedUsd: number;
  dailyBudgetUsd: number;
  budgetExceeded: boolean;
  byTier: Record<GroundingTier, { calls: number; inputTokens: number; outputTokens: number; estimatedUsd: number }>;
}

export interface TraceEntry {
  id: string;
  sessionId: string;
  timestamp: string;
  appName: string;
  bundleId: string;
  windowTitle: string;
  tier: GroundingTier;
  action: DesktopAction;
  safety: SafetyDecision;
  durationMs: number;
  outcome: 'ok' | 'blocked' | 'aborted' | 'error';
  error?: string;
}

export interface RecordedSkillStep {
  order: number;
  role: string;
  titleTemplate: string;
  actionType: ActionType;
  textParam?: string;
  fallbackNormalizedCoord?: { x: number; y: number };
}

export interface CompiledSkill {
  id: string;
  name: string;
  description: string;
  targetApp: string;
  bundleId: string;
  parameters: string[];
  steps: RecordedSkillStep[];
  createdAt: string;
}

export interface OverlayAnnotation {
  kind: 'highlight' | 'arrow' | 'badge' | 'cursor' | 'clear';
  rect?: Rect;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  label?: string;
  stepNumber?: number;
  colorHex?: string;
  durationMs?: number;
}

export type ModelProviderKind =
  | 'codex_cli'
  | 'gemini_cli'
  | 'agy_cli'
  | 'claude_cli'
  | 'anthropic'
  | 'gemini'
  | 'openai_compat'
  | 'demo';

export interface CLIAccountStatus {
  id: 'codex_cli' | 'gemini_cli' | 'agy_cli' | 'claude_cli';
  label: string;
  binary: string;
  installed: boolean;
  path?: string;
  streamingSupported?: boolean;
  acpSupported?: boolean;
}

export interface PermissionStatus {
  accessibility: boolean;
  screenRecording: boolean;
  microphone: boolean;
}

export type AppLanguage = 'zh' | 'en';

export interface LinengDiveConfig {
  socketPath: string;
  dataDir: string;
  adminPort: number;
  language: AppLanguage;
  provider: ModelProviderKind;
  apiBaseUrl?: string;
  geminiApiKey?: string;
  anthropicApiKey?: string;
  openaiCompatApiKey?: string;
  l1Model: string;
  l2Model: string;
  liveModel: string;
  dailyBudgetUsd: number;
  privacyMode: 'hybrid' | 'ax_only';
  appNotesEnabled: boolean;
  appBlacklist: string[];
  highRiskConfirm: boolean;
  maxStepsPerGoal: number;
  knownCanvasApps: string[];
}

export interface ObservationEnvelope {
  bundleId: string;
  windowTitle: string;
  displayWidth: number;
  displayHeight: number;
  capturedAt: number;
}

export interface NativeAdapter {
  ping(): Promise<boolean>;
  getPermissions?(): Promise<PermissionStatus>;
  getContext(): Promise<DesktopContext>;
  captureFrame(opts?: { maxDimension?: number; activeWindowOnly?: boolean }): Promise<CaptureFrame>;
  setBlacklist(bundleIds: string[]): Promise<void>;
  click(x: number, y: number, button?: 'left' | 'right', clickCount?: number, calmMs?: number): Promise<void>;
  requestConfirm?(intent: string, reason: string, timeoutSec?: number): Promise<boolean>;
  typeText(text: string): Promise<void>;
  scroll(deltaY: number, deltaX?: number): Promise<void>;
  drawOverlay(annotation: OverlayAnnotation): Promise<void>;
  updateHUD(state: string, text: string, costUsd?: number): Promise<void>;
  setLanguage?(language: AppLanguage): Promise<void>;
  resetAbort(): Promise<void>;
}
