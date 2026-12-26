import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import type {
  AXNode,
  BackgroundActionParams,
  CaptureFrame,
  DesktopContext,
  LinengDiveConfig,
  NativeAdapter,
  OverlayAnnotation,
  PermissionStatus,
} from '../types.ts';

const execFileAsync = promisify(execFile);

export const ANDROID_DEFAULT_BLACKLIST = [
  'com.onepassword.android',
  'com.agilebits.onepassword',
  'com.x8bit.bitwarden',
  'keepass2android.keepass2android',
  'com.lastpass.lpandroid',
  'com.google.android.apps.walletnfcrel',
];

export interface AndroidDeviceInfo {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  transportId?: string;
}

export type AdbExecResult = { stdout: string; stderr: string; buffer?: Buffer };
export type AdbExecFn = (args: string[], opts?: { binary?: boolean; timeoutMs?: number }) => Promise<AdbExecResult>;

const SAFE_PACKAGE_RE = /^[a-zA-Z0-9._]+$/;

const KEYEVENT_MAP: Record<string, string> = {
  home: 'KEYCODE_HOME',
  back: 'KEYCODE_BACK',
  enter: 'KEYCODE_ENTER',
  return: 'KEYCODE_ENTER',
  escape: 'KEYCODE_ESCAPE',
  esc: 'KEYCODE_ESCAPE',
  tab: 'KEYCODE_TAB',
  delete: 'KEYCODE_DEL',
  backspace: 'KEYCODE_DEL',
  space: 'KEYCODE_SPACE',
  recents: 'KEYCODE_APP_SWITCH',
  power: 'KEYCODE_POWER',
};

function decodeXmlAttr(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function parseBounds(bounds: string): { x: number; y: number; width: number; height: number } | null {
  const m = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!m) return null;
  const x1 = Number(m[1]);
  const y1 = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
    return null;
  }
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

/**
 * Parses `adb devices -l` output into structured Android device descriptors.
 */
export function parseAdbDevices(stdout: string): AndroidDeviceInfo[] {
  const out: AndroidDeviceInfo[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const info: AndroidDeviceInfo = { serial, state };
    for (const token of parts.slice(2)) {
      if (token.startsWith('model:')) info.model = token.slice('model:'.length);
      else if (token.startsWith('product:')) info.product = token.slice('product:'.length);
      else if (token.startsWith('transport_id:')) info.transportId = token.slice('transport_id:'.length);
    }
    out.push(info);
  }
  return out;
}

/**
 * Parses Android `uiautomator dump` XML into linengdive's standard `AXNode[]` format.
 * Security invariant: nodes with `password="true"` have their text/content-desc stripped.
 */
export function parseUIAutomatorXml(xml: string, maxNodes = 200): AXNode[] {
  const nodes: AXNode[] = [];
  const nodeRe = /<node\s+([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = nodeRe.exec(xml)) !== null && nodes.length < maxNodes) {
    const attrStr = match[1];
    const attrs = new Map<string, string>();
    const attrRe = /([\w:-]+)="([^"]*)"/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs.set(am[1], decodeXmlAttr(am[2]));
    }

    const boundsRaw = attrs.get('bounds') ?? '';
    const frame = parseBounds(boundsRaw);
    if (!frame || (frame.width === 0 && frame.height === 0)) continue;

    const isPassword = attrs.get('password') === 'true';
    const rawText = isPassword ? '' : (attrs.get('text') ?? '');
    const rawDesc = isPassword ? '' : (attrs.get('content-desc') ?? '');
    const role = attrs.get('class') ?? 'android.view.View';
    const resId = attrs.get('resource-id') ?? '';
    const clickable = attrs.get('clickable') === 'true';
    const title = rawText || rawDesc;

    if (!title && !clickable && !resId) continue;

    idx += 1;
    nodes.push({
      id: resId || `adb_${idx}`,
      role: isPassword ? 'AXSecureTextField' : role,
      title: isPassword ? 'Password Field' : (title || resId),
      value: isPassword ? undefined : (rawText || undefined),
      description: isPassword ? undefined : (rawDesc || undefined),
      enabled: attrs.get('enabled') !== 'false',
      focused: attrs.get('focused') === 'true',
      frame,
      children: [],
    });
  }
  return nodes;
}

function escapeAdbInputText(text: string): string {
  // Android `input text` treats %s as space and requires escaping shell metacharacters.
  return text
    .replaceAll(' ', '%s')
    .replace(/([\\"'`$&|;<>(){}[\]*?~#])/g, '\\$1');
}

function parseForegroundPackage(dumpsysWindow: string): { packageName: string; windowTitle: string } {
  const focusMatch = dumpsysWindow.match(/mCurrentFocus=Window\{[^\s]+\s+\S+\s+([a-zA-Z0-9._]+)\/([^\s}]+)\}/);
  if (focusMatch) {
    return { packageName: focusMatch[1], windowTitle: focusMatch[2] };
  }
  const resumedMatch = dumpsysWindow.match(/mResumedActivity:.*?\s([a-zA-Z0-9._]+)\/([^\s}]+)/);
  if (resumedMatch) {
    return { packageName: resumedMatch[1], windowTitle: resumedMatch[2] };
  }
  return { packageName: '', windowTitle: '' };
}

function parseWmSize(stdout: string): { width: number; height: number } {
  const override = stdout.match(/Override size:\s*(\d+)x(\d+)/);
  if (override) return { width: Number(override[1]), height: Number(override[2]) };
  const physical = stdout.match(/Physical size:\s*(\d+)x(\d+)/);
  if (physical) return { width: Number(physical[1]), height: Number(physical[2]) };
  return { width: 1080, height: 2400 };
}

/**
 * Optional, independent Android ADB Adapter implementing linengdive's `NativeAdapter` interface.
 * Keeps zero runtime npm dependencies and preserves linengdive's fail-closed privacy invariants:
 * - Uses `execFile` argument arrays only (no shell interpolation).
 * - Masks `password="true"` UIAutomator nodes.
 * - Blocks `getContext` / `captureFrame` on blacklisted password/wallet apps.
 * - `requestConfirm` fails closed (`false`) unless an interactive confirm callback is injected.
 */
export class AndroidADBAdapter extends EventEmitter implements NativeAdapter {
  private readonly adbBinary: string;
  private readonly serial?: string;
  private readonly execAdb: AdbExecFn;
  private readonly confirmHandler?: (intent: string, reason: string, timeoutSec?: number) => Promise<boolean>;
  private blacklist: Set<string>;
  private lastNodes: AXNode[] = [];
  private lastDisplay = { width: 1080, height: 2400 };

  constructor(
    config: Partial<Pick<LinengDiveConfig, 'appBlacklist'>> = {},
    opts: {
      adbBinary?: string;
      serial?: string;
      execAdb?: AdbExecFn;
      onConfirm?: (intent: string, reason: string, timeoutSec?: number) => Promise<boolean>;
    } = {},
  ) {
    super();
    this.adbBinary = opts.adbBinary ?? 'adb';
    this.serial = opts.serial;
    this.confirmHandler = opts.onConfirm;
    this.blacklist = new Set(
      [...ANDROID_DEFAULT_BLACKLIST, ...(config.appBlacklist ?? [])]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    this.execAdb = opts.execAdb ?? ((args, execOpts) => this.defaultExec(args, execOpts));
  }

  private withSerial(args: string[]): string[] {
    return this.serial ? ['-s', this.serial, ...args] : args;
  }

  private async defaultExec(
    args: string[],
    opts: { binary?: boolean; timeoutMs?: number } = {},
  ): Promise<AdbExecResult> {
    const fullArgs = this.withSerial(args);
    const timeout = opts.timeoutMs ?? 8000;
    if (opts.binary) {
      const { stdout, stderr } = await execFileAsync(this.adbBinary, fullArgs, {
        encoding: 'buffer',
        maxBuffer: 20 * 1024 * 1024,
        timeout,
      });
      return { stdout: '', stderr: String(stderr ?? ''), buffer: stdout };
    }
    const { stdout, stderr } = await execFileAsync(this.adbBinary, fullArgs, {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      timeout,
    });
    return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
  }

  private isBlacklisted(packageName: string): boolean {
    const pkg = packageName.trim().toLowerCase();
    if (!pkg) return false;
    for (const rule of this.blacklist) {
      if (pkg === rule || pkg.includes(rule)) return true;
    }
    return false;
  }

  async listDevices(): Promise<AndroidDeviceInfo[]> {
    const res = await this.execAdb(['devices', '-l'], { timeoutMs: 5000 });
    return parseAdbDevices(res.stdout);
  }

  async ping(): Promise<boolean> {
    try {
      const devices = await this.listDevices();
      if (this.serial) {
        return devices.some((d) => d.serial === this.serial && d.state === 'device');
      }
      return devices.some((d) => d.state === 'device');
    } catch {
      return false;
    }
  }

  async getPermissions(): Promise<PermissionStatus> {
    const online = await this.ping();
    return { accessibility: online, screenRecording: online, microphone: false };
  }

  async setBlacklist(bundleIds: string[]): Promise<void> {
    this.blacklist = new Set(
      [...ANDROID_DEFAULT_BLACKLIST, ...bundleIds]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  async getContext(): Promise<DesktopContext> {
    const t0 = Date.now();
    const [winRes, sizeRes] = await Promise.all([
      this.execAdb(['shell', 'dumpsys', 'window']),
      this.execAdb(['shell', 'wm', 'size']),
    ]);
    const { packageName, windowTitle } = parseForegroundPackage(winRes.stdout);
    const { width, height } = parseWmSize(sizeRes.stdout);
    this.lastDisplay = { width, height };

    if (this.isBlacklisted(packageName)) {
      this.lastNodes = [];
      return {
        appName: packageName,
        bundleId: packageName,
        pid: 0,
        windowTitle: '[PRIVACY_BLACKLISTED]',
        displayWidth: width,
        displayHeight: height,
        axNodes: [],
        nodeCount: 0,
        extractDurationMs: Date.now() - t0,
      };
    }

    const dumpRes = await this.execAdb(['shell', 'uiautomator', 'dump', '/dev/tty'], { timeoutMs: 10_000 });
    const xmlStart = dumpRes.stdout.indexOf('<?xml');
    const xml = xmlStart >= 0 ? dumpRes.stdout.slice(xmlStart) : dumpRes.stdout;
    const axNodes = parseUIAutomatorXml(xml, 200);
    this.lastNodes = axNodes;

    return {
      appName: packageName || 'Android',
      bundleId: packageName || 'android',
      pid: 0,
      windowTitle,
      displayWidth: width,
      displayHeight: height,
      axNodes,
      nodeCount: axNodes.length,
      extractDurationMs: Date.now() - t0,
    };
  }

  async captureFrame(): Promise<CaptureFrame> {
    const winRes = await this.execAdb(['shell', 'dumpsys', 'window']);
    const { packageName } = parseForegroundPackage(winRes.stdout);
    if (this.isBlacklisted(packageName)) {
      throw new Error(`Android capture blocked: "${packageName}" is in privacy blacklist.`);
    }

    const imgRes = await this.execAdb(['exec-out', 'screencap', '-p'], { binary: true, timeoutMs: 10_000 });
    const buf = imgRes.buffer ?? Buffer.from(imgRes.stdout, 'binary');
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    return {
      jpegBase64: buf.toString('base64'),
      width: this.lastDisplay.width,
      height: this.lastDisplay.height,
      byteSize: buf.length,
      frameHash: hash,
      excludedBundleIds: Array.from(this.blacklist),
    };
  }

  async click(x: number, y: number, _button: 'left' | 'right' = 'left', clickCount = 1): Promise<void> {
    const tx = String(Math.round(x));
    const ty = String(Math.round(y));
    const taps = Math.max(1, Math.min(3, clickCount));
    for (let i = 0; i < taps; i++) {
      await this.execAdb(['shell', 'input', 'tap', tx, ty]);
    }
  }

  async performBackgroundAction(params: BackgroundActionParams): Promise<boolean> {
    const target = this.lastNodes.find((n) => {
      if (params.nodeId && n.id === params.nodeId) return true;
      if (params.title && n.title.toLowerCase() === params.title.toLowerCase()) return true;
      return false;
    });
    if (!target) return false;
    const cx = Math.round(target.frame.x + target.frame.width / 2);
    const cy = Math.round(target.frame.y + target.frame.height / 2);
    await this.click(cx, cy);
    if (params.actionKind === 'type' && params.text) {
      await this.typeText(params.text);
    }
    return true;
  }

  async openApp(appName: string): Promise<boolean> {
    const pkg = appName.trim();
    if (!SAFE_PACKAGE_RE.test(pkg)) return false;
    if (this.isBlacklisted(pkg)) return false;
    await this.execAdb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
    return true;
  }

  async pressHotkey(keys: string[]): Promise<void> {
    for (const k of keys) {
      const code = KEYEVENT_MAP[k.trim().toLowerCase()];
      if (code) {
        await this.execAdb(['shell', 'input', 'keyevent', code]);
      }
    }
  }

  async typeText(text: string): Promise<void> {
    if (!/^[\x20-\x7E]+$/.test(text)) {
      throw new Error(
        'AndroidADBAdapter.typeText currently supports printable ASCII via `adb shell input text`. Non-ASCII/CJK input requires an IME bridge such as ADBKeyboard.',
      );
    }
    await this.execAdb(['shell', 'input', 'text', escapeAdbInputText(text)]);
  }

  async scroll(deltaY: number, deltaX = 0): Promise<void> {
    const cx = Math.round(this.lastDisplay.width / 2);
    const cy = Math.round(this.lastDisplay.height / 2);
    const moveY = Math.max(-600, Math.min(600, Math.round(deltaY)));
    const moveX = Math.max(-400, Math.min(400, Math.round(deltaX)));
    await this.execAdb([
      'shell',
      'input',
      'swipe',
      String(cx),
      String(cy),
      String(Math.max(0, cx + moveX)),
      String(Math.max(0, cy + moveY)),
      '220',
    ]);
  }

  async requestConfirm(intent: string, reason: string, timeoutSec = 30): Promise<boolean> {
    if (this.confirmHandler) {
      return this.confirmHandler(intent, reason, timeoutSec);
    }
    // Fail-closed: refuse high-risk actions when no interactive confirm UI is attached
    return false;
  }

  async drawOverlay(_annotation: OverlayAnnotation): Promise<void> {
    // No on-device overlay required for headless ADB mode
  }

  async updateHUD(_state: string, _text: string, _costUsd?: number): Promise<void> {
    // Status is reported through host CLI/MCP/Admin Console
  }

  async resetAbort(): Promise<void> {}

  close(): void {
    this.removeAllListeners();
  }
}
