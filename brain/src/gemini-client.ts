import type { AXNode, CaptureFrame, DesktopAction, LinengDiveConfig } from './types.ts';
import { buildElementTable, formatElementTableForPrompt } from './router.ts';

export interface ModelPlanResult {
  action: DesktopAction;
  inputTokens: number;
  outputTokens: number;
  modelUsed?: string;
}

/**
 * BYOK Google Gemini API adapter:
 * - L1: Fast semantic grounding over compact AXUIElement JSON (gemini-3.5-flash-lite)
 * - L2: On-demand screenshot visual grounding (gemini-3.6-flash)
 * - Live: BidiGenerateContent WebSocket configuration builder with Context Window Compression
 *         and Session Resumption to bypass the default 2-minute A/V session cap.
 */
export class GeminiClient {
  private readonly config: LinengDiveConfig;

  constructor(config: LinengDiveConfig) {
    this.config = config;
  }

  hasApiKey(): boolean {
    return Boolean(this.config.geminiApiKey && this.config.geminiApiKey.trim().length > 0);
  }

  async planFromAX(goal: string, appName: string, nodes: AXNode[]): Promise<ModelPlanResult> {
    if (!this.hasApiKey()) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const table = buildElementTable(nodes, 90);
    const prompt = [
      `You are linengdive's fast desktop grounding agent.`,
      `Active app: ${appName}.`,
      `User goal: ${goal}`,
      `Pick the single next UI action from these numbered #1..#N elements (JSON only, no markdown):`,
      `{"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetNodeId":"ax_x","targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.0}`,
      `Elements:\n${formatElementTableForPrompt(table)}`,
    ].join('\n');

    return this.callGenerateContent(this.config.l1Model, [{ text: prompt }], 'L1_AX_SEMANTIC');
  }

  async planFromScreenshot(goal: string, appName: string, frame: CaptureFrame, nodes: AXNode[] = []): Promise<ModelPlanResult> {
    if (!this.hasApiKey()) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    const table = buildElementTable(nodes, 40);
    const prompt = [
      `You are linengdive's visual computer-use fallback agent.`,
      `Active app: ${appName}. Screen dimensions: ${frame.width}x${frame.height}.`,
      `User goal: ${goal}`,
      table.length ? `Known UI marks (#N):\n${formatElementTableForPrompt(table)}` : '',
      `Return ONLY valid JSON for the single next action:`,
      `{"type":"click|double_click|right_click|type|scroll|annotate|done","targetIndex":1,"targetLabel":"...","x":0,"y":0,"text":"...","intent":"short explanation","confidence":0.0}`,
    ].filter(Boolean).join('\n');

    return this.callGenerateContent(
      this.config.l2Model,
      [
        { text: prompt },
        { inline_data: { mime_type: 'image/jpeg', data: frame.jpegBase64 } },
      ],
      'L2_VISUAL_CU',
    );
  }

  /** Builds the BidiGenerateContent setup payload for Gemini Live API full-duplex sessions. */
  buildLiveSetupPayload(systemInstruction: string, resumptionHandle?: string): Record<string, unknown> {
    const setup: Record<string, unknown> = {
      model: `models/${this.config.liveModel}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
      },
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      // Bypass default 2-minute A/V cap using rolling context compression + session resumption
      contextWindowCompression: {
        slidingWindow: {},
      },
      sessionResumption: resumptionHandle ? { handle: resumptionHandle } : {},
      tools: [
        {
          functionDeclarations: [
            {
              name: 'desktop_execute_goal',
              description: 'Execute a desktop UI goal locally via linengdive hybrid grounding.',
              parameters: {
                type: 'OBJECT',
                properties: {
                  goal: { type: 'STRING' },
                },
                required: ['goal'],
              },
            },
            {
              name: 'desktop_annotate_guide',
              description: 'Highlight an element or draw guidance overlay on the user screen.',
              parameters: {
                type: 'OBJECT',
                properties: {
                  target: { type: 'STRING' },
                  label: { type: 'STRING' },
                },
                required: ['target', 'label'],
              },
            },
            {
              name: 'escalate_to_antigravity',
              description: 'Hand off complex coding, terminal, or multi-file tasks to Antigravity agentapi.',
              parameters: {
                type: 'OBJECT',
                properties: {
                  prompt: { type: 'STRING' },
                },
                required: ['prompt'],
              },
            },
          ],
        },
      ],
    };
    return { setup };
  }

  private async callGenerateContent(
    model: string,
    parts: Array<Record<string, unknown>>,
    tier: 'L1_AX_SEMANTIC' | 'L2_VISUAL_CU',
  ): Promise<ModelPlanResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.config.geminiApiKey!)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
      }),
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini API ${resp.status}: ${errText.slice(0, 300)}`);
    }

    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
    const parsed = JSON.parse(rawText) as Partial<DesktopAction>;

    const action: DesktopAction = {
      type: parsed.type ?? 'done',
      tier,
      x: parsed.x,
      y: parsed.y,
      text: parsed.text,
      targetIndex: typeof parsed.targetIndex === 'number' ? parsed.targetIndex : undefined,
      targetNodeId: parsed.targetNodeId,
      targetLabel: parsed.targetLabel,
      intent: parsed.intent ?? 'Planned by Gemini',
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.75,
    };

    return {
      action,
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      modelUsed: model,
    };
  }
}
