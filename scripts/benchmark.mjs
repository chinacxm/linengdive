import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  FrameDiffDetector,
  HybridRouter,
  LinengDiveEngine,
  SafetyGuard,
  UnifiedModelProvider,
  UnixIPCClient,
  buildElementTable,
  mapFrameCoordToScreen,
  matchInstantCommand,
  resolveElementFromTable,
  startAdminServer,
} from '../brain/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Number(sorted[idx].toFixed(3));
}

function summarizeMs(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: samples.length,
    minMs: Number((sorted[0] ?? 0).toFixed(3)),
    p50Ms: pct(sorted, 0.50),
    p95Ms: pct(sorted, 0.95),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
  };
}

async function runNativeCrossAppBench(benchBin) {
  const out = execFileSync(benchBin, ['--cross-app', '--iterations', '50'], {
    encoding: 'utf8',
    timeout: 60000,
  });
  return JSON.parse(out);
}

async function runNativeIPCBench(benchBin) {
  const sockPath = `/tmp/linengdive-bench-${Date.now()}.sock`;
  const proc = spawn(benchBin, ['--ipc-server', sockPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IPC bench server timeout')), 5000);
    proc.stdout.on('data', (chunk) => {
      if (String(chunk).includes('IPC_READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`IPC bench server exited early: ${code}`));
    });
  });

  const client = new UnixIPCClient(sockPath);
  const pingSamples = [];
  const ctxSamples = [];
  try {
    await client.connect();
    for (let i = 0; i < 300; i += 1) {
      const t0 = performance.now();
      await client.ping();
      pingSamples.push(performance.now() - t0);
    }
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      await client.getContext();
      ctxSamples.push(performance.now() - t0);
    }
  } finally {
    client.close();
    proc.kill('SIGTERM');
    fs.rmSync(sockPath, { force: true });
  }

  return {
    pingRpc: summarizeMs(pingSamples),
    contextGetRpc: summarizeMs(ctxSamples),
  };
}

async function runBrainStressBench() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-bench-'));
  try {
    const router = new HybridRouter(DEFAULT_CONFIG);
    const guard = new SafetyGuard(DEFAULT_CONFIG);
    const diff = new FrameDiffDetector();

    const mockContext = {
      appName: 'System Settings',
      bundleId: 'com.apple.systempreferences',
      pid: 1,
      windowTitle: 'Appearance',
      windowFrame: { x: 100, y: 80, width: 900, height: 640 },
      displayWidth: 1440,
      displayHeight: 900,
      axNodes: Array.from({ length: 40 }, (_, idx) => ({
        id: `ax_${idx}`,
        role: 'AXButton',
        title: `Control ${idx}`,
        enabled: true,
        focused: idx === 0,
        frame: { x: 120 + idx * 10, y: 120, width: 80, height: 28 },
        children: [],
      })),
      nodeCount: 40,
      extractDurationMs: 12,
    };

    // 2,000x Router + SafetyGuard + Coord Rescaling + FrameDiff
    const microT0 = performance.now();
    let blockedCount = 0;
    for (let i = 0; i < 2000; i += 1) {
      router.selectTier({ goal: i % 3 === 0 ? 'run tests' : 'Click Control 5', context: mockContext });
      const sd = guard.evaluate({
        context: mockContext,
        goal: i % 2 === 0 ? 'Delete file' : 'Open tab',
        action: { type: 'click', tier: 'L1_AX_SEMANTIC', intent: 'Click', confidence: 0.9 },
      });
      if (sd.decision !== 'allow') blockedCount += 1;
      mapFrameCoordToScreen(640, 360, { width: 1280, height: 720 }, mockContext, false);
      diff.check(i % 4 === 0 ? `h_${i}` : 'static_hash');
    }
    const microElapsedMs = performance.now() - microT0;

    // 100x 3-step multi-step engine workflows
    const workflowSamples = [];
    for (let run = 0; run < 100; run += 1) {
      let stage = 0;
      const adapter = {
        ping: async () => true,
        getContext: async () => ({ ...mockContext, windowTitle: `Stage ${stage}` }),
        captureFrame: async () => ({
          jpegBase64: '',
          width: 1280,
          height: 800,
          sourceRect: { x: 0, y: 0, width: 1440, height: 900 },
          byteSize: 100,
          frameHash: `f_${stage}`,
          excludedBundleIds: [],
        }),
        setBlacklist: async () => {},
        click: async () => { stage += 1; },
        typeText: async () => {},
        scroll: async () => {},
        drawOverlay: async () => {},
        updateHUD: async () => {},
        resetAbort: async () => {},
      };
      const engine = new LinengDiveEngine({ ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo' }, adapter);
      let call = 0;
      engine.provider.planFromAX = async () => {
        call += 1;
        if (call <= 2) {
          return {
            action: { type: 'click', tier: 'L1_AX_SEMANTIC', x: 200, y: 150, intent: `Step ${call}`, confidence: 0.9 },
            inputTokens: 80,
            outputTokens: 15,
          };
        }
        return {
          action: { type: 'done', tier: 'L1_AX_SEMANTIC', intent: 'Done', confidence: 0.99 },
          inputTokens: 60,
          outputTokens: 10,
        };
      };
      const t0 = performance.now();
      const res = await engine.executeGoalLoop('Complete 3-step workflow', { mode: 'act', settleDelayMs: 0 });
      workflowSamples.push(performance.now() - t0);
      if (res.status !== 'completed' || res.totalSteps !== 3) {
        throw new Error(`Multi-step benchmark failure at run ${run}: ${res.status}`);
      }
    }

    // 120 concurrent AdminServer requests (40 valid GET, 40 unauth 401, 40 cross-origin 403)
    const adminEngine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo', adminPort: 0 },
      {
        ping: async () => true,
        getPermissions: async () => ({ accessibility: true, screenRecording: true, microphone: true }),
        getContext: async () => mockContext,
        captureFrame: async () => { throw new Error('unused'); },
        setBlacklist: async () => {},
        click: async () => {},
        typeText: async () => {},
        scroll: async () => {},
        drawOverlay: async () => {},
        updateHUD: async () => {},
        resetAbort: async () => {},
      },
    );
    const admin = await startAdminServer(adminEngine, 0);
    const adminSamples = [];
    let unauthBlocked = 0;
    let originBlocked = 0;
    try {
      await Promise.all(
        Array.from({ length: 120 }, async (_, idx) => {
          const t0 = performance.now();
          if (idx % 3 === 0) {
            const r = await fetch(`${admin.url}/api/state`);
            await r.text();
          } else if (idx % 3 === 1) {
            const r = await fetch(`${admin.url}/api/config`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{"provider":"demo"}',
            });
            if (r.status === 401) unauthBlocked += 1;
            await r.text();
          } else {
            const r = await fetch(`${admin.url}/api/config`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Origin: 'https://evil.example',
                'X-Linengdive-Token': admin.sessionToken,
              },
              body: '{"provider":"demo"}',
            });
            if (r.status === 403) originBlocked += 1;
            await r.text();
          }
          adminSamples.push(performance.now() - t0);
        }),
      );
    } finally {
      await admin.close();
    }

    // v0.7.0: 2,000x Instant Fast-Path (<1ms zero-LLM) + 1,000x #1..#N Element Table snapping
    const instantSamples = [];
    const instantGoals = ['scroll down', '向下滚动', 'next tab', '新建标签页', 'open Safari', '打开 日历'];
    for (let i = 0; i < 2000; i += 1) {
      const t0 = performance.now();
      matchInstantCommand(instantGoals[i % instantGoals.length], process.platform);
      instantSamples.push(performance.now() - t0);
    }

    const somSamples = [];
    for (let i = 0; i < 1000; i += 1) {
      const t0 = performance.now();
      const tbl = buildElementTable(mockContext.axNodes, 90);
      resolveElementFromTable(tbl, { targetIndex: (i % 40) + 1 });
      somSamples.push(performance.now() - t0);
    }

    // v0.7.0: 100x Streaming NDJSON line-by-line 3-step dispatch (measures TTFA & total)
    const streamTtfaSamples = [];
    const streamTotalSamples = [];
    for (let run = 0; run < 100; run += 1) {
      const streamEngine = new LinengDiveEngine(
        { ...DEFAULT_CONFIG, dataDir: tmpDir, provider: 'demo' },
        {
          ping: async () => true,
          getContext: async () => mockContext,
          captureFrame: async () => { throw new Error('unused'); },
          setBlacklist: async () => {},
          click: async () => {},
          performBackgroundAction: async () => true,
          typeText: async () => {},
          scroll: async () => {},
          drawOverlay: async () => {},
          updateHUD: async () => {},
          resetAbort: async () => {},
        },
      );
      async function* mockNdjson() {
        yield '{"type":"click","targetIndex":2,"intent":"Invoke #2"}\n';
        yield '{"type":"scroll","deltaY":-120,"intent":"Scroll down"}\n';
        yield '{"type":"done","intent":"Completed"}\n';
      }
      const t0 = performance.now();
      const sRes = await streamEngine.executeStreamingPlan('Stream 3 steps', mockNdjson(), { mode: 'background' });
      streamTotalSamples.push(performance.now() - t0);
      streamTtfaSamples.push(sRes.firstActionMs ?? 0);
      if (sRes.status !== 'completed' || sRes.totalSteps !== 3) {
        throw new Error(`Streaming benchmark failure at run ${run}: ${sRes.status}`);
      }
    }

    return {
      microOps2000Ms: Number(microElapsedMs.toFixed(2)),
      microOpsPerSec: Math.round(2000 / (microElapsedMs / 1000)),
      highRiskIntercepted: blockedCount,
      instantFastPath2000: summarizeMs(instantSamples),
      elementTableSnap1000: summarizeMs(somSamples),
      streamingDispatch100: {
        ttfa: summarizeMs(streamTtfaSamples),
        total: summarizeMs(streamTotalSamples),
      },
      multiStep100Workflows: summarizeMs(workflowSamples),
      admin120Concurrent: {
        ...summarizeMs(adminSamples),
        unauth401Blocked: `${unauthBlocked}/40`,
        crossOrigin403Blocked: `${originBlocked}/40`,
      },
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runLiveCLIBench() {
  const results = [];
  for (const kind of ['codex_cli', 'gemini_cli']) {
    const cfg = { ...DEFAULT_CONFIG, provider: kind, l1Model: '' };
    const provider = new UnifiedModelProvider(cfg);
    if (!provider.isConfigured()) {
      results.push({ provider: kind, skipped: true, reason: 'CLI not installed' });
      continue;
    }
    const t0 = performance.now();
    const res = await provider.testConnection();
    const elapsedMs = Number((performance.now() - t0).toFixed(1));
    results.push({
      provider: kind,
      ok: res.ok,
      coldStartLatencyMs: elapsedMs,
      detail: res.detail.slice(0, 120),
    });
  }
  return results;
}

const brainOnly = process.argv.includes('--brain-only') || process.platform !== 'darwin';
const memGb = Math.round(os.totalmem() / (1024 ** 3));

let osLabel = `${os.type()} ${os.release()}`;
let cpuBrand = os.cpus()[0]?.model || process.arch;
let nativeCrossApp = null;
let nativeIPC = null;

if (process.platform === 'darwin') {
  try {
    osLabel = `macOS ${execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim()}`;
    cpuBrand = execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim();
  } catch {
    // keep os.type fallback
  }
}

if (!brainOnly && process.platform === 'darwin') {
  const benchBin = path.join(REPO_ROOT, 'native/.build/release/LinengDiveBench');
  if (!fs.existsSync(benchBin)) {
    execFileSync('swift', ['build', '--package-path', path.join(REPO_ROOT, 'native'), '-c', 'release'], {
      stdio: 'inherit',
    });
  }
  nativeCrossApp = await runNativeCrossAppBench(benchBin);
  nativeIPC = await runNativeIPCBench(benchBin);
}

const brainStress = await runBrainStressBench();
const liveCLIs = brainOnly ? [] : await runLiveCLIBench();

const fullReport = {
  measuredAt: new Date().toISOString(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    os: osLabel,
    cpu: cpuBrand,
    memoryGb: memGb,
    node: process.version,
  },
  nativeCrossApp,
  nativeIPC,
  brainStress,
  liveCLIs,
};

console.log(JSON.stringify(fullReport, null, 2));
