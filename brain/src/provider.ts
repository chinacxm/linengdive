import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AXNode,
  CaptureFrame,
  CLIAccountStatus,
  DesktopAction,
  LinengDiveConfig,
  ModelProviderKind,
} from './types.ts';
import { GeminiClient, type ModelPlanResult } from './gemini-client.ts';
import { flattenAXNodes } from './router.ts';

function runProcessClosedStdin(
  binary: string,
  args: string[],
  opts: { timeoutMs: number; env: NodeJS.ProcessEnv; cwd: string },
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env,
      cwd: opts.cwd,
    });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        reject(new Error(`CLI timed out after ${opts.timeoutMs}ms`));
      }
    }, opts.timeoutMs);

    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.once('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.once('close', (status) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({ status, stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
  });
}

const CLI_PROVIDERS: Array<{ id: CLIAccountStatus['id']; label: string; binary: string }> = [
  { id: 'codex_cli', label: 'ChatGPT / Codex 会员 (codex CLI)', binary: 'codex' },
  { id: 'gemini_cli', label: 'Google Gemini 会员 (gemini CLI)', binary: 'gemini' },
  { id: 'agy_cli', label: 'Antigravity 会员 (agy CLI)', binary: 'agy' },
  { id: 'claude_cli', label: 'Claude 会员 (claude CLI)', binary: 'claude' },
];

export function isSubscriptionProvider(kind: ModelProviderKind): boolean {
  return kind === 'codex_cli' || kind === 'gemini_cli' || kind === 'agy_cli' || kind === 'claude_cli';
}

export function resolveBinaryPath(binary: string): string | undefined {
  const home = os.homedir();
  const dirs = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
  ];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const full = path.join(dir, binary);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {
      // keep searching
    }
  }
  return undefined;
}

export function detectInstalledCLIs(): CLIAccountStatus[] {
  return CLI_PROVIDERS.map((item) => {
    const found = resolveBinaryPath(item.binary);
    return {
      id: item.id,
      label: item.label,
      binary: item.binary,
      installed: Boolean(found),
      path: found,
    };
  });
}

function extractFirstJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error(`Model did not return valid JSON: ${cleaned.slice(0, 180)}`);
  }
}

/**
 * Multi-provider model planner supporting:
 * - Subscription CLI modes (zero extra API cost, uses user's own logged-in official CLI):
 *   'codex_cli' (ChatGPT/Codex), 'gemini_cli' (Gemini), 'agy_cli' (Antigravity), 'claude_cli' (Claude)
 * - BYOK API Key modes: 'gemini' (Google AI Studio), 'openai_compat' (OpenAI / OpenRouter / Ollama)
 * - Zero-key offline mode: 'demo'
 */
export class UnifiedModelProvider {
  private readonly config: LinengDiveConfig;
  private readonly gemini: GeminiClient;

  constructor(config: LinengDiveConfig) {
    this.config = config;
    this.gemini = new GeminiClient(config);
  }

  isConfigured(): boolean {
    if (this.config.provider === 'demo') return true;
    if (isSubscriptionProvider(this.config.provider)) {
      const entry = CLI_PROVIDERS.find((c) => c.id === this.config.provider);
      return Boolean(entry && resolveBinaryPath(entry.binary));
    }
    if (this.config.provider === 'openai_compat') {
      if (this.config.apiBaseUrl?.includes('127.0.0.1') || this.config.apiBaseUrl?.includes('localhost')) {
        return true;
      }
      return Boolean(this.config.geminiApiKey?.trim());
    }
    return this.gemini.hasApiKey();
  }

  async testConnection(): Promise<{ ok: boolean; detail: string }> {
    if (this.config.provider === 'demo') {
      return { ok: true, detail: 'Demo 离线演练模式就绪（无需网络与 Key）。' };
    }
    if (isSubscriptionProvider(this.config.provider)) {
      const entry = CLI_PROVIDERS.find((c) => c.id === this.config.provider)!;
      const bin = resolveBinaryPath(entry.binary);
      if (!bin) {
        return { ok: false, detail: `未在本机找到 ${entry.binary} CLI，请先安装并登录。` };
      }
      try {
        const text = await this.invokeSubscriptionCLI(
          this.config.provider,
          'Reply with ONLY this JSON: {"ok":true}',
          35000,
        );
        return { ok: true, detail: `${entry.label} 连通成功 (${bin}) · 返回: ${text.slice(0, 80)}` };
      } catch (err) {
        return { ok: false, detail: `${entry.label} 调用失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (!this.isConfigured()) {
      return { ok: false, detail: '当前 API Key 模式未配置密钥。' };
    }
    return { ok: true, detail: `Provider (${this.config.provider}) 配置已就绪。` };
  }

  async planFromAX(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[] = [],
    stepHistory: string[] = [],
  ): Promise<ModelPlanResult> {
    if (this.config.provider === 'demo') {
      return this.planDemo(goal, nodes, 'L1_AX_SEMANTIC');
    }
    const goalWithHistory = stepHistory.length
      ? `${goal}\n[Already completed steps: ${stepHistory.join(' -> ')}. If the overall goal is now satisfied, return {"type":"done","intent":"Goal complete","confidence":0.95}.]`
      : goal;
    if (isSubscriptionProvider(this.config.provider)) {
      return this.planViaSubscriptionCLI(goalWithHistory, appName, nodes, appNotes);
    }
    if (this.config.provider === 'openai_compat') {
      return this.callOpenAICompatAX(goalWithHistory, appName, nodes, appNotes);
    }
    const enrichedGoal = appNotes.length
      ? `${goalWithHistory}\n[Per-app notes for ${appName}: ${appNotes.join(' | ')}]`
      : goalWithHistory;
    return this.gemini.planFromAX(enrichedGoal, appName, nodes);
  }

  async planFromScreenshot(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[] = [],
    stepHistory: string[] = [],
  ): Promise<ModelPlanResult> {
    if (this.config.provider === 'demo') {
      return this.planDemo(goal, [], 'L2_VISUAL_CU');
    }
    const goalWithHistory = stepHistory.length
      ? `${goal}\n[Already completed steps: ${stepHistory.join(' -> ')}. If the overall goal is now satisfied, return {"type":"done","intent":"Goal complete","confidence":0.95}.]`
      : goal;
    if (isSubscriptionProvider(this.config.provider)) {
      return this.planVisualViaSubscriptionCLI(goalWithHistory, appName, frame, appNotes);
    }
    if (this.config.provider === 'openai_compat') {
      return this.callOpenAICompatVisual(goalWithHistory, appName, frame, appNotes);
    }
    const enrichedGoal = appNotes.length
      ? `${goalWithHistory}\n[Per-app notes for ${appName}: ${appNotes.join(' | ')}]`
      : goalWithHistory;
    return this.gemini.planFromScreenshot(enrichedGoal, appName, frame);
  }

  private async planViaSubscriptionCLI(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const compact = flattenAXNodes(nodes, 90).map((n) => ({
      id: n.id,
      role: n.role,
      title: n.title,
      cx: Math.round(n.frame.x + n.frame.width / 2),
      cy: Math.round(n.frame.y + n.frame.height / 2),
    }));
    const prompt = [
      `You are linengdive desktop grounding planner. Do NOT run any tools; output ONLY a single raw JSON object.`,
      `Active app: ${appName}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      `Schema: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetNodeId":"ax_x","targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.85}`,
      `Nodes: ${JSON.stringify(compact)}`,
    ]
      .filter(Boolean)
      .join('\n');

    const raw = await this.invokeSubscriptionCLI(this.config.provider, prompt, 35000);
    const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
    return {
      action: {
        type: parsed.type ?? 'done',
        tier: 'L1_AX_SEMANTIC',
        x: parsed.x,
        y: parsed.y,
        text: parsed.text,
        targetNodeId: parsed.targetNodeId,
        targetLabel: parsed.targetLabel,
        intent: parsed.intent ?? `Planned via ${this.config.provider}`,
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.8,
      },
      inputTokens: 0,
      outputTokens: 0,
    };
  }

  private async planVisualViaSubscriptionCLI(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const tmpImg = path.join(os.tmpdir(), `linengdive-frame-${Date.now()}.jpg`);
    fs.writeFileSync(tmpImg, Buffer.from(frame.jpegBase64, 'base64'));
    try {
      const prompt = [
        `Inspect the screenshot at ${tmpImg} (${frame.width}x${frame.height}) for active app "${appName}".`,
        appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
        `Goal: ${goal}`,
        `Output ONLY raw JSON: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.8}`,
      ]
        .filter(Boolean)
        .join('\n');

      const raw = await this.invokeSubscriptionCLI(this.config.provider, prompt, 45000, tmpImg);
      const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
      return {
        action: {
          type: parsed.type ?? 'done',
          tier: 'L2_VISUAL_CU',
          x: parsed.x,
          y: parsed.y,
          text: parsed.text,
          targetLabel: parsed.targetLabel,
          intent: parsed.intent ?? `Visual planned via ${this.config.provider}`,
          confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.75,
        },
        inputTokens: 0,
        outputTokens: 0,
      };
    } finally {
      fs.rmSync(tmpImg, { force: true });
    }
  }

  private async invokeSubscriptionCLI(
    kind: ModelProviderKind,
    prompt: string,
    timeoutMs: number,
    imagePath?: string,
  ): Promise<string> {
    const home = os.homedir();
    const env = {
      ...process.env,
      GEMINI_CLI_TRUST_WORKSPACE: 'true',
      PATH: `${path.join(home, '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ''}`,
    };

    let binary = '';
    let args: string[] = [];
    let codexOutFile: string | null = null;

    if (kind === 'codex_cli') {
      binary = resolveBinaryPath('codex') || 'codex';
      codexOutFile = path.join(os.tmpdir(), `linengdive-codex-out-${Date.now()}.txt`);
      // Skip git repo check, capture last message cleanly via -o, cap reasoning effort for speed
      args = ['exec', '--skip-git-repo-check', '-c', 'model_reasoning_effort=low', '-o', codexOutFile];
      if (imagePath) {
        args.push('-i', imagePath);
      }
      args.push(prompt);
    } else if (kind === 'gemini_cli') {
      binary = resolveBinaryPath('gemini') || 'gemini';
      args = ['--skip-trust', '-p', prompt];
      if (this.config.l1Model && !this.config.l1Model.startsWith('gpt')) {
        args.unshift('-m', this.config.l1Model);
      }
    } else if (kind === 'agy_cli') {
      binary = resolveBinaryPath('agy') || 'agy';
      args = ['-p', prompt];
    } else if (kind === 'claude_cli') {
      binary = resolveBinaryPath('claude') || 'claude';
      args = ['-p', prompt];
    } else {
      throw new Error(`Not a subscription CLI provider: ${kind}`);
    }

    try {
      const res = await runProcessClosedStdin(binary, args, {
        timeoutMs,
        env,
        cwd: os.tmpdir(),
      });
      if (codexOutFile && fs.existsSync(codexOutFile)) {
        const captured = fs.readFileSync(codexOutFile, 'utf8').trim();
        if (captured) return captured;
      }
      if (res.stdout) return res.stdout;
      if (res.stderr && res.stderr.includes('{')) return res.stderr;
      if (res.status !== 0) {
        throw new Error(`CLI exited with code ${res.status}: ${(res.stderr || res.stdout).slice(0, 200)}`);
      }
      return res.stdout;
    } finally {
      if (codexOutFile) fs.rmSync(codexOutFile, { force: true });
    }
  }

  private planDemo(
    goal: string,
    nodes: AXNode[],
    tier: 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU',
  ): ModelPlanResult {
    const flat = flattenAXNodes(nodes, 20);
    const first = flat[0];
    const action: DesktopAction = {
      type: goal.toLowerCase().includes('scroll') ? 'scroll' : 'annotate',
      tier,
      targetNodeId: first?.id,
      targetLabel: first?.title || 'Demo Target',
      x: first ? first.frame.x + first.frame.width / 2 : 640,
      y: first ? first.frame.y + first.frame.height / 2 : 360,
      rect: first?.frame ?? { x: 540, y: 320, width: 200, height: 48 },
      deltaY: -160,
      intent: `[Demo] Planned for "${goal}"`,
      confidence: 0.99,
    };
    return { action, inputTokens: 0, outputTokens: 0 };
  }

  private async callOpenAICompatAX(
    goal: string,
    appName: string,
    nodes: AXNode[],
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const baseUrl = (this.config.apiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const compact = flattenAXNodes(nodes, 100).map((n) => ({
      id: n.id,
      role: n.role,
      title: n.title,
      cx: Math.round(n.frame.x + n.frame.width / 2),
      cy: Math.round(n.frame.y + n.frame.height / 2),
    }));
    const prompt = [
      `Active app: ${appName}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      `Return JSON only: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetNodeId":"ax_x","targetLabel":"...","x":0,"y":0,"text":"...","intent":"...","confidence":0.8}`,
      `Nodes: ${JSON.stringify(compact)}`,
    ]
      .filter(Boolean)
      .join('\n');

    return this.postChatCompletions(baseUrl, this.config.l1Model, [{ role: 'user', content: prompt }], 'L1_AX_SEMANTIC');
  }

  private async callOpenAICompatVisual(
    goal: string,
    appName: string,
    frame: CaptureFrame,
    appNotes: string[],
  ): Promise<ModelPlanResult> {
    const baseUrl = (this.config.apiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const text = [
      `Active app: ${appName}. Screen: ${frame.width}x${frame.height}.`,
      appNotes.length ? `Per-app notes: ${appNotes.join(' | ')}` : '',
      `Goal: ${goal}`,
      `Return JSON only: {"type":"click|double_click|right_click|type|scroll|annotate|done","targetLabel":"...","x":0,"y":0,"text":"...","intent":"...","confidence":0.8}`,
    ]
      .filter(Boolean)
      .join('\n');

    return this.postChatCompletions(
      baseUrl,
      this.config.l2Model,
      [
        {
          role: 'user',
          content: [
            { type: 'text', text },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${frame.jpegBase64}` } },
          ],
        },
      ],
      'L2_VISUAL_CU',
    );
  }

  private async postChatCompletions(
    baseUrl: string,
    model: string,
    messages: Array<Record<string, unknown>>,
    tier: 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU',
  ): Promise<ModelPlanResult> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.geminiApiKey) {
      headers.Authorization = `Bearer ${this.config.geminiApiKey}`;
    }
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`OpenAI-compat API ${resp.status}: ${errText.slice(0, 300)}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const raw = data.choices?.[0]?.message?.content ?? '{}';
    const parsed = extractFirstJsonObject(raw) as Partial<DesktopAction>;
    return {
      action: {
        type: parsed.type ?? 'done',
        tier,
        x: parsed.x,
        y: parsed.y,
        text: parsed.text,
        targetNodeId: parsed.targetNodeId,
        targetLabel: parsed.targetLabel,
        intent: parsed.intent ?? 'Planned by OpenAI-compat provider',
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.75,
      },
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  }
}
