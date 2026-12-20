import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ActionType, CompiledSkill, RecordedSkillStep } from './types.ts';

export interface RawRecordedEvent {
  role: string;
  title: string;
  actionType: ActionType;
  text?: string;
  x?: number;
  y?: number;
  displayWidth: number;
  displayHeight: number;
}

/**
 * Compiles demonstrated desktop interactions into reusable, parameterized
 * Antigravity Skills (JSON + SKILL.md) for near-zero-cost deterministic replay.
 */
export class SkillRecorder {
  private readonly skillsDir: string;
  private active = false;
  private events: RawRecordedEvent[] = [];
  private currentApp = '';
  private currentBundleId = '';

  constructor(dataDir: string) {
    this.skillsDir = path.join(dataDir, 'skills');
    fs.mkdirSync(this.skillsDir, { recursive: true });
  }

  startRecording(appName: string, bundleId: string): void {
    this.active = true;
    this.events = [];
    this.currentApp = appName;
    this.currentBundleId = bundleId;
  }

  recordEvent(ev: RawRecordedEvent): void {
    if (!this.active) return;
    this.events.push(ev);
  }

  stopAndCompile(name: string, description: string): CompiledSkill {
    this.active = false;
    const params = new Set<string>();
    const steps: RecordedSkillStep[] = this.events.map((ev, idx) => {
      let textParam: string | undefined;
      if (ev.actionType === 'type' && ev.text) {
        const paramName = `input_${idx + 1}`;
        params.add(paramName);
        textParam = `\${${paramName}}`;
      }
      return {
        order: idx + 1,
        role: ev.role,
        titleTemplate: ev.title,
        actionType: ev.actionType,
        textParam,
        fallbackNormalizedCoord:
          ev.x !== undefined && ev.y !== undefined && ev.displayWidth > 0 && ev.displayHeight > 0
            ? {
                x: Number((ev.x / ev.displayWidth).toFixed(4)),
                y: Number((ev.y / ev.displayHeight).toFixed(4)),
              }
            : undefined,
      };
    });

    const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const skill: CompiledSkill = {
      id,
      name,
      description,
      targetApp: this.currentApp,
      bundleId: this.currentBundleId,
      parameters: Array.from(params),
      steps,
      createdAt: new Date().toISOString(),
    };

    const jsonPath = path.join(this.skillsDir, `${id}.json`);
    fs.writeFileSync(jsonPath, JSON.stringify(skill, null, 2), 'utf8');
    return skill;
  }

  listSkills(): CompiledSkill[] {
    if (!fs.existsSync(this.skillsDir)) return [];
    const files = fs.readdirSync(this.skillsDir).filter((f) => f.endsWith('.json'));
    const skills: CompiledSkill[] = [];
    for (const file of files) {
      try {
        skills.push(JSON.parse(fs.readFileSync(path.join(this.skillsDir, file), 'utf8')));
      } catch {
        // ignore corrupted files
      }
    }
    return skills.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getSkill(idOrName: string): CompiledSkill | null {
    const all = this.listSkills();
    return all.find((s) => s.id === idOrName || s.name.toLowerCase() === idOrName.toLowerCase()) ?? null;
  }

  exportSkillMarkdown(skill: CompiledSkill): string {
    const stepLines = skill.steps
      .map(
        (s) =>
          `${s.order}. **${s.actionType}** on \`${s.role}\` ("${s.titleTemplate}")${
            s.textParam ? ` with \`${s.textParam}\`` : ''
          }`,
      )
      .join('\n');

    return [
      '---',
      `name: ${skill.id}`,
      `description: ${skill.description}`,
      '---',
      '',
      `# ${skill.name}`,
      '',
      `Target app: **${skill.targetApp}** (\`${skill.bundleId}\`)`,
      '',
      '## Replay Steps',
      stepLines || '_No steps recorded._',
      '',
    ].join('\n');
  }
}
