import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  LinengDiveEngine,
  createPlatformAdapter,
  loadConfig,
  saveConfig,
} from '../../../brain/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_URI = 'ui://linengdive/dashboard.html';
const DASHBOARD_HTML_PATH = path.resolve(__dirname, '../../mcp-app/dashboard.html');
const PACKAGE_JSON_PATH = path.resolve(__dirname, '../../../package.json');

function resolvePackageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8')) as { version?: string };
    return pkg.version || '0.8.0';
  } catch {
    return '0.8.0';
  }
}

const SERVER_VERSION = resolvePackageVersion();

const config = loadConfig();
const ipc = createPlatformAdapter(config);
const engine = new LinengDiveEngine(config, ipc);

function readDashboardHtml(): string {
  try {
    return fs.readFileSync(DASHBOARD_HTML_PATH, 'utf8');
  } catch {
    return '<html><body><h1>linengdive Dashboard missing</h1></body></html>';
  }
}

const TOOLS = [
  {
    name: 'desktop_get_context',
    title: 'Inspect Active Desktop Window',
    description: 'Returns the active app, bundle ID, window title, and compact AXUIElement tree.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'desktop_execute_goal',
    title: 'Execute Desktop UI Goal',
    description: 'Runs a high-level desktop UI task inside the local Fast Brain (L1 AX -> L2 Visual fallback).',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Natural language desktop UI goal.' },
        mode: { type: 'string', enum: ['act', 'background', 'guide', 'dry-run'], default: 'act' },
        forceVisual: { type: 'boolean', default: false },
      },
      required: ['goal'],
    },
  },
  {
    name: 'desktop_annotate_guide',
    title: 'Highlight UI Element (Guidance Mode)',
    description: 'Draws a transparent click-through highlight box and label over the target UI element.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'UI element or control to highlight.' },
      },
      required: ['goal'],
    },
  },
  {
    name: 'desktop_list_skills',
    title: 'List Recorded Desktop Skills',
    description: 'Lists compiled Record-to-Skill workflows saved locally.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'desktop_replay_skill',
    title: 'Replay Recorded Desktop Skill',
    description: 'Replays a compiled desktop Skill by id or name.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrName: { type: 'string' },
      },
      required: ['idOrName'],
    },
  },
  {
    name: 'desktop_get_dashboard',
    title: 'linengdive Dashboard',
    description: 'Opens the interactive linengdive dashboard (audit timeline, Skills, privacy blacklist, cost meter).',
    inputSchema: { type: 'object', properties: {} },
    _meta: {
      ui: { resourceUri: DASHBOARD_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'linengdive' },
          { type: 'global', title: 'linengdive' },
        ],
      },
    },
  },
  {
    name: 'app_update_privacy',
    title: 'Update Privacy Settings (App Only)',
    description: 'Updates privacyMode or appBlacklist from the linengdive MCP App dashboard.',
    inputSchema: {
      type: 'object',
      properties: {
        privacyMode: { type: 'string', enum: ['hybrid', 'ax_only'] },
        addBundleId: { type: 'string' },
        removeBundleId: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_clear_traces',
    title: 'Clear Audit Traces (App Only)',
    description: 'Clears local linengdive JSONL audit traces.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_replay_skill',
    title: 'Replay Skill (App Only)',
    description: 'Replays a recorded Skill from the linengdive MCP App dashboard.',
    inputSchema: {
      type: 'object',
      properties: { idOrName: { type: 'string' } },
      required: ['idOrName'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

function send(msg: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handleToolCall(name: string, args: Record<string, unknown>) {
  if (name === 'desktop_get_context') {
    const online = await ipc.ping();
    if (!online) {
      return {
        content: [{ type: 'text', text: 'linengdive native daemon is offline. Start LinengDiveApp to inspect live AX context.' }],
        structuredContent: { daemonOnline: false, socketPath: config.socketPath },
      };
    }
    const ctx = await ipc.getContext();
    return {
      content: [{ type: 'text', text: `Active app: ${ctx.appName} (${ctx.bundleId}), window: "${ctx.windowTitle}", AX nodes: ${ctx.nodeCount} (${ctx.extractDurationMs.toFixed(1)}ms).` }],
      structuredContent: ctx,
    };
  }

  if (name === 'desktop_execute_goal') {
    const goal = String(args.goal ?? '');
    const mode =
      args.mode === 'guide' || args.mode === 'background' || args.mode === 'dry-run'
        ? args.mode
        : 'act';
    const maxSteps = typeof args.maxSteps === 'number' ? args.maxSteps : undefined;
    const res = await engine.executeGoalLoop(goal, {
      mode,
      maxSteps,
      forceVisual: Boolean(args.forceVisual),
    });
    return {
      content: [{
        type: 'text',
        text: `[${res.status}] steps=${res.totalSteps} escalations=${res.escalations} · ${res.summary} · ${res.durationMs}ms`,
      }],
      structuredContent: res,
    };
  }

  if (name === 'desktop_annotate_guide') {
    const goal = String(args.goal ?? '');
    const res = await engine.executeGoal(goal, { mode: 'guide' });
    return {
      content: [{ type: 'text', text: `[${res.status}] ${res.summary}` }],
      structuredContent: res,
    };
  }

  if (name === 'desktop_list_skills') {
    const skills = engine.recorder.listSkills();
    return {
      content: [{ type: 'text', text: `Found ${skills.length} recorded Skill(s).` }],
      structuredContent: { skills },
    };
  }

  if (name === 'desktop_replay_skill') {
    const skill = engine.recorder.getSkill(String(args.idOrName ?? ''));
    if (!skill) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Skill not found: ${args.idOrName}` }],
      };
    }
    const results = [];
    for (const step of skill.steps) {
      const stepRes = await engine.executeGoal(step.titleTemplate, { mode: 'act' });
      results.push({ order: step.order, status: stepRes.status, summary: stepRes.summary });
      if (stepRes.status !== 'completed') break;
    }
    return {
      content: [{ type: 'text', text: `Replayed skill "${skill.name}" (${results.length}/${skill.steps.length} steps).` }],
      structuredContent: { skill: skill.name, results },
    };
  }

  if (name === 'desktop_get_dashboard') {
    const daemonOnline = await ipc.ping();
    const cost = engine.costTracker.getSummary();
    const traces = engine.traces.list(25);
    const skills = engine.recorder.listSkills();
    const dashboardData = {
      daemonOnline,
      socketPath: config.socketPath,
      privacyMode: config.privacyMode,
      appBlacklist: config.appBlacklist,
      cost,
      traces,
      skills,
    };
    return {
      content: [{
        type: 'text',
        text: `linengdive Dashboard · Daemon: ${daemonOnline ? 'ONLINE' : 'OFFLINE'} · Privacy: ${config.privacyMode} · Traces: ${traces.length} · Skills: ${skills.length} · Est. cost: $${cost.totalEstimatedUsd.toFixed(4)}`,
      }],
      structuredContent: dashboardData,
    };
  }

  if (name === 'app_update_privacy') {
    if (args.privacyMode === 'hybrid' || args.privacyMode === 'ax_only') {
      config.privacyMode = args.privacyMode;
    }
    if (typeof args.addBundleId === 'string' && args.addBundleId.trim()) {
      const id = args.addBundleId.trim();
      if (!config.appBlacklist.includes(id)) config.appBlacklist.push(id);
    }
    if (typeof args.removeBundleId === 'string' && args.removeBundleId.trim()) {
      config.appBlacklist = config.appBlacklist.filter((id) => id !== args.removeBundleId);
    }
    saveConfig(config);
    await ipc.setBlacklist(config.appBlacklist).catch(() => {});
    return handleToolCall('desktop_get_dashboard', {});
  }

  if (name === 'app_clear_traces') {
    engine.traces.clear();
    return handleToolCall('desktop_get_dashboard', {});
  }

  if (name === 'app_replay_skill') {
    return handleToolCall('desktop_replay_skill', args);
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: { name: 'linengdive-desktop', version: SERVER_VERSION },
      },
    });
    return;
  }

  if (method === 'notifications/initialized') return;

  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'resources/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: DASHBOARD_URI,
            name: 'linengdive Dashboard',
            mimeType: 'text/html;profile=mcp-app',
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      },
    });
    return;
  }

  if (method === 'resources/read') {
    const uri = String(params?.uri ?? '');
    if (uri === DASHBOARD_URI) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: DASHBOARD_URI,
              mimeType: 'text/html;profile=mcp-app',
              text: readDashboardHtml(),
            },
          ],
        },
      });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32002, message: `Resource not found: ${uri}` } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name ?? '');
    const toolArgs = (params?.arguments ?? {}) as Record<string, unknown>;
    try {
      const result = await handleToolCall(toolName, toolArgs);
      send({ jsonrpc: '2.0', id, result });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      });
    }
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});
