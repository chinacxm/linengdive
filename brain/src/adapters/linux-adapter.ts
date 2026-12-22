import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBinaryPath } from '../provider.ts';
import type {
  AppLanguage,
  AXNode,
  BackgroundActionParams,
  CaptureFrame,
  DesktopContext,
  LinengDiveConfig,
  LocalSpeechResult,
  NativeAdapter,
  OverlayAnnotation,
  PermissionStatus,
} from '../types.ts';

/**
 * Strictly validates that a local Whisper HTTP server URL points ONLY to loopback
 * (`127.0.0.1`, `::1`, or `localhost`), ensuring voice audio never leaves the machine.
 */
export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === 'localhost';
  } catch {
    return false;
  }
}

export interface LinuxCommandRunner {
  (binary: string, args: string[], opts?: { timeoutMs?: number; input?: string }): Promise<{ stdout: string; stderr: string }>;
}

export function defaultLinuxRunner(
  binary: string,
  args: string[],
  opts: { timeoutMs?: number; input?: string } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const hasInput = typeof opts.input === 'string';
    const child = spawn(binary, args, {
      stdio: [hasInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timeoutMs = opts.timeoutMs ?? 10000;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        reject(new Error(`Linux command timed out after ${timeoutMs}ms: ${binary}`));
      }
    }, timeoutMs);

    child.stdout?.on('data', (d) => { stdout += String(d); });
    child.stderr?.on('data', (d) => { stderr += String(d); });
    child.once('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.once('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`${path.basename(binary)} exited with code ${code}: ${stderr.trim() || stdout.trim()}`));
        } else {
          resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        }
      }
    });

    if (hasInput && child.stdin) {
      child.stdin.write(opts.input!, 'utf8');
      child.stdin.end();
    }
  });
}

export interface LinuxCapabilities {
  sessionType: 'wayland' | 'x11' | 'headless';
  xdotool: string | null;
  ydotool: string | null;
  wtype: string | null;
  xprop: string | null;
  grim: string | null;
  scrot: string | null;
  maim: string | null;
  importBin: string | null;
  gnomeScreenshot: string | null;
  zenity: string | null;
  kdialog: string | null;
  notifySend: string | null;
  wlCopy: string | null;
  xclip: string | null;
  python3: string | null;
  secretTool: string | null;
  audioRecord: string | null;
  gtkLaunch?: string | null;
  whisperCli?: string | null;
}

export function detectLinuxCapabilities(env: NodeJS.ProcessEnv = process.env): LinuxCapabilities {
  const sessionType: LinuxCapabilities['sessionType'] = env.WAYLAND_DISPLAY
    ? 'wayland'
    : env.DISPLAY
      ? 'x11'
      : 'headless';
  return {
    sessionType,
    xdotool: resolveBinaryPath('xdotool') ?? null,
    ydotool: resolveBinaryPath('ydotool') ?? null,
    wtype: resolveBinaryPath('wtype') ?? null,
    xprop: resolveBinaryPath('xprop') ?? null,
    grim: resolveBinaryPath('grim') ?? null,
    scrot: resolveBinaryPath('scrot') ?? null,
    maim: resolveBinaryPath('maim') ?? null,
    importBin: resolveBinaryPath('import') ?? null,
    gnomeScreenshot: resolveBinaryPath('gnome-screenshot') ?? null,
    zenity: resolveBinaryPath('zenity') ?? null,
    kdialog: resolveBinaryPath('kdialog') ?? null,
    notifySend: resolveBinaryPath('notify-send') ?? null,
    wlCopy: resolveBinaryPath('wl-copy') ?? null,
    xclip: resolveBinaryPath('xclip') ?? null,
    python3: resolveBinaryPath('python3') ?? null,
    secretTool: resolveBinaryPath('secret-tool') ?? null,
    audioRecord: resolveBinaryPath('pw-record') ?? resolveBinaryPath('parecord') ?? resolveBinaryPath('arecord') ?? null,
    gtkLaunch: resolveBinaryPath('gtk-launch') ?? null,
    whisperCli: resolveBinaryPath('whisper-cli') ?? resolveBinaryPath('whisper-cpp') ?? resolveBinaryPath('whisper') ?? null,
  };
}

/**
 * Native Linux Desktop Adapter supporting X11 and Wayland:
 * - Active window & AT-SPI2 accessibility tree extraction (masking password fields)
 * - Fail-closed privacy blacklist screen capture via grim / scrot / maim / import / gnome-screenshot
 * - 300ms Calm pre-click physical pointer-drift guard via xdotool getmouselocation
 * - Mouse/keyboard synthesis via xdotool / ydotool / wtype + Unicode/CJK clipboard paste (wl-copy / xclip)
 * - Wayland scroll fallback via ydotool mousemove --wheel
 * - Native physical Confirm dialog via zenity / kdialog (fail-closed if unavailable)
 * - Coaching notifications via notify-send
 */
export class LinuxNativeAdapter extends EventEmitter implements NativeAdapter {
  private readonly runner: LinuxCommandRunner;
  private readonly caps: LinuxCapabilities;
  private blacklist: string[];
  private language: AppLanguage;
  private aborted = false;

  constructor(
    config: Pick<LinengDiveConfig, 'appBlacklist' | 'language'>,
    opts: { runner?: LinuxCommandRunner; caps?: LinuxCapabilities } = {},
  ) {
    super();
    this.blacklist = [...(config.appBlacklist ?? [])];
    this.language = config.language ?? 'zh';
    this.runner = opts.runner ?? defaultLinuxRunner;
    this.caps = opts.caps ?? detectLinuxCapabilities();
  }

  getCapabilities(): LinuxCapabilities {
    return { ...this.caps };
  }

  private ensureNotAborted(): void {
    if (this.aborted) {
      throw new Error('Execution aborted by emergency stop');
    }
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async getPermissions(): Promise<PermissionStatus> {
    const hasDisplay = this.caps.sessionType !== 'headless';
    const hasInput = Boolean(this.caps.xdotool || this.caps.ydotool);
    const hasCapture = Boolean(
      this.caps.grim || this.caps.scrot || this.caps.maim || this.caps.importBin || this.caps.gnomeScreenshot,
    );
    return {
      accessibility: hasDisplay && hasInput,
      screenRecording: hasDisplay && hasCapture,
      microphone: Boolean(this.caps.audioRecord),
    };
  }

  async setBlacklist(bundleIds: string[]): Promise<void> {
    this.blacklist = [...bundleIds];
  }

  async setLanguage(language: AppLanguage): Promise<void> {
    this.language = language;
  }

  async resetAbort(): Promise<void> {
    this.aborted = false;
  }

  async getContext(): Promise<DesktopContext> {
    const start = Date.now();
    let appName = 'Linux Desktop';
    let bundleId = `linux.${this.caps.sessionType}`;
    let pid = 0;
    let windowTitle = '';
    let windowFrame = { x: 0, y: 0, width: 1920, height: 1080 };
    let displayWidth = 1920;
    let displayHeight = 1080;

    if (this.caps.sessionType === 'x11' && this.caps.xdotool) {
      try {
        const { stdout: winId } = await this.runner(this.caps.xdotool, ['getactivewindow']);
        if (winId) {
          const [pidRes, nameRes, geomRes, dispRes] = await Promise.all([
            this.runner(this.caps.xdotool, ['getwindowpid', winId]).catch(() => ({ stdout: '0', stderr: '' })),
            this.runner(this.caps.xdotool, ['getwindowname', winId]).catch(() => ({ stdout: '', stderr: '' })),
            this.runner(this.caps.xdotool, ['getwindowgeometry', '--shell', winId]).catch(() => ({ stdout: '', stderr: '' })),
            this.runner(this.caps.xdotool, ['getdisplaygeometry']).catch(() => ({ stdout: '1920 1080', stderr: '' })),
          ]);
          pid = Number(pidRes.stdout) || 0;
          windowTitle = nameRes.stdout;
          const dims = dispRes.stdout.split(/\s+/).map(Number);
          if (dims.length >= 2 && dims[0] > 0 && dims[1] > 0) {
            displayWidth = dims[0];
            displayHeight = dims[1];
          }
          const kv = Object.fromEntries(
            geomRes.stdout
              .split('\n')
              .map((l) => l.split('='))
              .filter((p) => p.length === 2),
          );
          if (Number(kv.WIDTH) > 0 && Number(kv.HEIGHT) > 0) {
            windowFrame = {
              x: Number(kv.X) || 0,
              y: Number(kv.Y) || 0,
              width: Number(kv.WIDTH),
              height: Number(kv.HEIGHT),
            };
          }
          if (this.caps.xprop) {
            const prop = await this.runner(this.caps.xprop, ['-id', winId, 'WM_CLASS']).catch(() => ({ stdout: '', stderr: '' }));
            const matches = [...prop.stdout.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
            if (matches.length > 0) {
              appName = matches[matches.length - 1];
              bundleId = matches[0].toLowerCase();
            }
          }
        }
      } catch {
        // fallback cleanly
      }
    }

    const axNodes = await this.extractAtSpiNodes();
    return {
      appName,
      bundleId,
      pid,
      windowTitle,
      windowFrame,
      displayWidth,
      displayHeight,
      axNodes,
      nodeCount: axNodes.length,
      extractDurationMs: Date.now() - start,
    };
  }

  private async extractAtSpiNodes(): Promise<AXNode[]> {
    if (!this.caps.python3 || this.caps.sessionType === 'headless') return [];
    const pyScript = `
import json, sys
try:
  import pyatspi
except Exception:
  print("[]"); sys.exit(0)
out = []
try:
  desktop = pyatspi.Registry.getDesktop(0)
  for app in desktop:
    if not app: continue
    for win in app:
      try:
        if not win.getState().contains(pyatspi.STATE_ACTIVE): continue
      except Exception:
        continue
      stack = [win]
      while stack and len(out) < 80:
        node = stack.pop()
        try:
          role = node.getRoleName()
          if role == "password text": continue
          comp = node.queryComponent()
          ext = comp.getExtents(pyatspi.DESKTOP_COORDS)
          if ext.width > 1 and ext.height > 1 and (node.name or role in ("push button","text","menu item","page tab","check box","link")):
            out.append({
              "id": f"atspi_{len(out)+1}",
              "role": role,
              "title": node.name or "",
              "enabled": True,
              "focused": node.getState().contains(pyatspi.STATE_FOCUSED),
              "frame": {"x": ext.x, "y": ext.y, "width": ext.width, "height": ext.height},
              "children": []
            })
          for i in range(min(node.childCount, 40)):
            stack.append(node[i])
        except Exception:
          pass
except Exception:
  pass
print(json.dumps(out))
`;
    try {
      const { stdout } = await this.runner(this.caps.python3, ['-c', pyScript], { timeoutMs: 3000 });
      const parsed = JSON.parse(stdout || '[]');
      return Array.isArray(parsed) ? (parsed as AXNode[]) : [];
    } catch {
      return [];
    }
  }

  async captureFrame(opts: { maxDimension?: number; activeWindowOnly?: boolean } = {}): Promise<CaptureFrame> {
    this.ensureNotAborted();
    const ctx = await this.getContext();
    const blLower = this.blacklist.map((b) => b.toLowerCase());
    if (blLower.includes(ctx.bundleId.toLowerCase()) || blLower.includes(ctx.appName.toLowerCase())) {
      throw new Error(`Screen capture blocked by privacy blacklist: ${ctx.bundleId}`);
    }

    const tmpFile = path.join(os.tmpdir(), `linengdive-linux-${Date.now()}.jpg`);
    try {
      if (this.caps.sessionType === 'wayland' && this.caps.grim) {
        await this.runner(this.caps.grim, ['-t', 'jpeg', '-q', '70', tmpFile]);
      } else if (this.caps.scrot) {
        const args = opts.activeWindowOnly ? ['-u', '-q', '70', tmpFile] : ['-q', '70', tmpFile];
        await this.runner(this.caps.scrot, args);
      } else if (this.caps.maim) {
        await this.runner(this.caps.maim, [tmpFile]);
      } else if (this.caps.importBin) {
        await this.runner(this.caps.importBin, ['-window', 'root', tmpFile]);
      } else if (this.caps.gnomeScreenshot) {
        await this.runner(this.caps.gnomeScreenshot, ['-f', tmpFile]);
      } else {
        throw new Error('No Linux screenshot tool found (install grim for Wayland or scrot/maim/imagemagick for X11).');
      }

      const buf = fs.readFileSync(tmpFile);
      return {
        jpegBase64: buf.toString('base64'),
        width: ctx.displayWidth,
        height: ctx.displayHeight,
        sourceRect: { x: 0, y: 0, width: ctx.displayWidth, height: ctx.displayHeight },
        byteSize: buf.length,
        frameHash: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16),
        excludedBundleIds: [...this.blacklist],
      };
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }

  private async readX11Cursor(): Promise<{ x: number; y: number } | null> {
    if (!this.caps.xdotool) return null;
    try {
      const { stdout } = await this.runner(this.caps.xdotool, ['getmouselocation', '--shell'], { timeoutMs: 1500 });
      const kv = Object.fromEntries(
        stdout.split('\n').map((l) => l.split('=')).filter((p) => p.length === 2),
      );
      if (kv.X !== undefined && kv.Y !== undefined) {
        return { x: Number(kv.X), y: Number(kv.Y) };
      }
      return null;
    } catch {
      return null;
    }
  }

  async click(
    x: number,
    y: number,
    button: 'left' | 'right' = 'left',
    clickCount = 1,
    calmMs = 300,
  ): Promise<void> {
    this.ensureNotAborted();

    // 300ms Calm pre-click physical pointer-drift guard (X11)
    if (calmMs > 0 && this.caps.sessionType === 'x11' && this.caps.xdotool) {
      const p0 = await this.readX11Cursor();
      if (p0) {
        const deadline = Date.now() + calmMs;
        while (Date.now() < deadline) {
          this.ensureNotAborted();
          const p1 = await this.readX11Cursor();
          if (p1 && Math.hypot(p1.x - p0.x, p1.y - p0.y) >= 3.0) {
            this.aborted = true;
            this.emit('safety.emergency_stop', { reason: 'calm_guard_user_moved' });
            throw new Error('Calm guard cancelled click: physical pointer moved >= 3px');
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      }
    }

    const rx = String(Math.round(x));
    const ry = String(Math.round(y));
    const btnCode = button === 'right' ? '3' : '1';

    if (this.caps.sessionType === 'x11' && this.caps.xdotool) {
      await this.runner(this.caps.xdotool, [
        'mousemove', '--sync', rx, ry,
        'click', '--repeat', String(Math.max(1, clickCount)), btnCode,
      ]);
      return;
    }
    if (this.caps.ydotool) {
      await this.runner(this.caps.ydotool, ['mousemove', '--absolute', '-x', rx, '-y', ry]);
      const ydBtn = button === 'right' ? '0xC1' : '0xC0';
      for (let i = 0; i < Math.max(1, clickCount); i += 1) {
        await this.runner(this.caps.ydotool, ['click', ydBtn]);
      }
      return;
    }
    throw new Error('No Linux input tool found (install xdotool for X11 or ydotool for Wayland).');
  }

  async typeText(text: string): Promise<void> {
    this.ensureNotAborted();
    const hasNonAscii = !/^[\x20-\x7E]*$/.test(text);

    // Wayland CJK/Unicode clipboard paste via wl-copy + Ctrl+V
    if (this.caps.sessionType === 'wayland') {
      if (hasNonAscii && this.caps.wlCopy && (this.caps.wtype || this.caps.ydotool)) {
        await this.runner(this.caps.wlCopy, [], { input: text });
        if (this.caps.wtype) {
          await this.runner(this.caps.wtype, ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl']);
        } else if (this.caps.ydotool) {
          await this.runner(this.caps.ydotool, ['key', '29:1', '47:1', '47:0', '29:0']);
        }
        return;
      }
      if (this.caps.wtype) {
        await this.runner(this.caps.wtype, ['--', text]);
        return;
      }
    }

    // X11 CJK/Unicode clipboard paste via xclip + xdotool key ctrl+v
    if (this.caps.sessionType === 'x11' && hasNonAscii && this.caps.xclip && this.caps.xdotool) {
      await this.runner(this.caps.xclip, ['-selection', 'clipboard'], { input: text });
      await this.runner(this.caps.xdotool, ['key', '--clearmodifiers', 'ctrl+v']);
      return;
    }

    if (this.caps.xdotool) {
      await this.runner(this.caps.xdotool, ['type', '--clearmodifiers', '--delay', '12', '--', text]);
      return;
    }
    if (this.caps.ydotool) {
      await this.runner(this.caps.ydotool, ['type', '--', text]);
      return;
    }
    throw new Error('No Linux typing tool found (install xdotool/xclip, wtype/wl-copy, or ydotool).');
  }

  async scroll(deltaY: number, deltaX = 0): Promise<void> {
    this.ensureNotAborted();
    if (this.caps.sessionType === 'x11' && this.caps.xdotool) {
      if (deltaY !== 0) {
        const btn = deltaY > 0 ? '4' : '5';
        const steps = Math.max(1, Math.min(10, Math.round(Math.abs(deltaY) / 40)));
        await this.runner(this.caps.xdotool, ['click', '--repeat', String(steps), btn]);
      }
      if (deltaX !== 0) {
        const btn = deltaX > 0 ? '7' : '6';
        const steps = Math.max(1, Math.min(10, Math.round(Math.abs(deltaX) / 40)));
        await this.runner(this.caps.xdotool, ['click', '--repeat', String(steps), btn]);
      }
      return;
    }
    if (this.caps.ydotool) {
      const stepsY = deltaY === 0 ? 0 : Math.sign(deltaY) * Math.max(1, Math.min(10, Math.round(Math.abs(deltaY) / 40)));
      const stepsX = deltaX === 0 ? 0 : Math.sign(deltaX) * Math.max(1, Math.min(10, Math.round(Math.abs(deltaX) / 40)));
      if (stepsY !== 0 || stepsX !== 0) {
        await this.runner(this.caps.ydotool, ['mousemove', '--wheel', '-x', String(stepsX), '-y', String(stepsY)]);
      }
      return;
    }
    throw new Error('Linux scroll requires xdotool (X11) or ydotool (Wayland).');
  }

  async performBackgroundAction(params: BackgroundActionParams): Promise<boolean> {
    this.ensureNotAborted();
    if (!this.caps.python3 || this.caps.sessionType === 'headless') return false;
    const pyScript = `
import json, sys
try:
  import pyatspi
  req = json.loads(sys.stdin.read() or "{}")
except Exception:
  print("BG_FAIL"); sys.exit(0)
target_id = req.get("nodeId") or ""
target_title = req.get("title") or ""
target_role = req.get("role") or ""
kind = req.get("actionKind") or "click"
text = req.get("text") or ""
matched = None
idx = 0
try:
  desktop = pyatspi.Registry.getDesktop(0)
  for app in desktop:
    if not app: continue
    for win in app:
      try:
        if not win.getState().contains(pyatspi.STATE_ACTIVE): continue
      except Exception:
        continue
      stack = [win]
      while stack and idx < 80:
        node = stack.pop()
        try:
          role = node.getRoleName()
          if role == "password text": continue
          comp = node.queryComponent()
          ext = comp.getExtents(pyatspi.DESKTOP_COORDS)
          title = node.name or ""
          if ext.width > 1 and ext.height > 1 and (title or role in ("push button","text","menu item","page tab","check box","link")):
            idx += 1
            nid = f"atspi_{idx}"
            if target_id and nid == target_id:
              matched = node; break
            if matched is None and target_title and title == target_title and (not target_role or role == target_role):
              matched = node
          for i in range(min(node.childCount, 40)):
            stack.append(node[i])
        except Exception:
          pass
except Exception:
  pass
if matched is None:
  print("BG_FAIL"); sys.exit(0)
try:
  if matched.getRoleName() == "password text":
    print("BG_FAIL"); sys.exit(0)
  if kind == "type":
    et = matched.queryEditableText()
    if et and et.setTextContents(text):
      print("BG_OK"); sys.exit(0)
  else:
    act = matched.queryAction()
    if act and act.nActions > 0 and act.doAction(0):
      print("BG_OK"); sys.exit(0)
except Exception:
  pass
print("BG_FAIL")
`;
    try {
      const { stdout } = await this.runner(this.caps.python3, ['-c', pyScript], {
        timeoutMs: 4000,
        input: JSON.stringify(params),
      });
      return stdout.includes('BG_OK');
    } catch {
      return false;
    }
  }

  async openApp(appName: string): Promise<boolean> {
    this.ensureNotAborted();
    const trimmed = appName.trim();
    if (
      !trimmed ||
      trimmed.length > 64 ||
      trimmed.startsWith('-') ||
      /[\/\\;&|`$<>]/.test(trimmed) ||
      trimmed.includes('..') ||
      trimmed.includes('://')
    ) {
      return false;
    }
    const normalized = trimmed.toLowerCase();
    if (this.caps.gtkLaunch) {
      try {
        await this.runner(this.caps.gtkLaunch, [normalized], { timeoutMs: 4000 });
        return true;
      } catch {
        // Fall through to PATH lookup
      }
    }
    const bin = resolveBinaryPath(normalized);
    if (!bin) return false;
    try {
      const child = spawn(bin, [], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  async pressHotkey(keys: string[]): Promise<void> {
    this.ensureNotAborted();
    if (!Array.isArray(keys) || keys.length === 0) return;
    const mods: string[] = [];
    let main = '';
    const keyMap: Record<string, string> = {
      tab: 'Tab',
      enter: 'Return',
      return: 'Return',
      esc: 'Escape',
      escape: 'Escape',
      left: 'Left',
      right: 'Right',
      up: 'Up',
      down: 'Down',
      backspace: 'BackSpace',
      delete: 'Delete',
      space: 'space',
      '[': 'bracketleft',
      ']': 'bracketright',
    };
    for (const raw of keys) {
      const k = raw.trim().toLowerCase();
      if (!k) continue;
      if (k === 'ctrl' || k === 'control' || k === 'cmd' || k === 'command') {
        if (!mods.includes('ctrl')) mods.push('ctrl');
      } else if (k === 'shift') {
        if (!mods.includes('shift')) mods.push('shift');
      } else if (k === 'alt' || k === 'option') {
        if (!mods.includes('alt')) mods.push('alt');
      } else if (keyMap[k]) {
        main = keyMap[k];
      } else if (/^f([1-9]|1[0-2])$/.test(k)) {
        main = k.toUpperCase();
      } else if (/^[a-z0-9]$/.test(k)) {
        main = k;
      } else {
        throw new Error(`Unsupported Linux hotkey token: ${raw}`);
      }
    }
    if (!main) {
      throw new Error(`Hotkey sequence missing main key: ${keys.join('+')}`);
    }

    if (this.caps.sessionType === 'wayland' && this.caps.wtype) {
      const args: string[] = [];
      for (const m of mods) args.push('-M', m);
      args.push('-k', main);
      for (const m of [...mods].reverse()) args.push('-m', m);
      await this.runner(this.caps.wtype, args);
      return;
    }
    if (this.caps.xdotool) {
      const combo = [...mods, main].join('+');
      await this.runner(this.caps.xdotool, ['key', '--clearmodifiers', combo]);
      return;
    }
    throw new Error('Linux hotkey requires xdotool (X11) or wtype (Wayland).');
  }

  /**
   * On-device offline speech dictation on Linux using local audio capture
   * (`pw-record` / `parecord` / `arecord`) + strictly-loopback `whisper.cpp` server
   * (`LINENGDIVE_WHISPER_URL=http://127.0.0.1:8178/inference`) or local `whisper-cli`.
   * Never sends audio off-device and deletes the temporary WAV file immediately.
   */
  async listenOnce(opts?: { timeoutSec?: number; language?: AppLanguage }): Promise<LocalSpeechResult> {
    this.ensureNotAborted();
    const timeoutSec = Math.max(3, Math.min(15, opts?.timeoutSec ?? 6));
    const langCode = (opts?.language ?? this.language) === 'en' ? 'en' : 'zh';
    const whisperUrl = (process.env.LINENGDIVE_WHISPER_URL || '').trim();
    const whisperModel = (process.env.LINENGDIVE_WHISPER_MODEL || '').trim();

    if (!this.caps.audioRecord) {
      return {
        ok: false,
        transcript: '',
        onDevice: true,
        detail: 'No Linux audio recorder found (install pipewire pw-record, pulseaudio parecord, or alsa-utils arecord).',
      };
    }

    if (whisperUrl && !isLoopbackHttpUrl(whisperUrl)) {
      return {
        ok: false,
        transcript: '',
        onDevice: true,
        detail: 'Blocked: LINENGDIVE_WHISPER_URL must be a literal loopback http://127.0.0.1 or http://localhost address.',
      };
    }

    if (!whisperUrl && !this.caps.whisperCli) {
      return {
        ok: false,
        transcript: '',
        onDevice: true,
        detail: 'Configure local whisper.cpp server (LINENGDIVE_WHISPER_URL=http://127.0.0.1:8178/inference) or install whisper-cli for Linux offline STT.',
      };
    }

    const tmpWav = path.join(os.tmpdir(), `linengdive-stt-${Date.now()}.wav`);
    try {
      const recName = path.basename(this.caps.audioRecord);
      if (recName === 'arecord') {
        await this.runner(
          this.caps.audioRecord,
          ['-d', String(timeoutSec), '-f', 'S16_LE', '-r', '16000', '-c', '1', '-q', tmpWav],
          { timeoutMs: (timeoutSec + 4) * 1000 },
        );
      } else {
        // pw-record / parecord run until stopped; cap via timeout(1) or runner timeout gracefully
        const timeoutBin = resolveBinaryPath('timeout');
        if (timeoutBin) {
          await this.runner(
            timeoutBin,
            [String(timeoutSec), this.caps.audioRecord, '--rate=16000', '--channels=1', tmpWav],
            { timeoutMs: (timeoutSec + 4) * 1000 },
          ).catch(() => {});
        } else {
          await this.runner(
            this.caps.audioRecord,
            ['--rate=16000', '--channels=1', tmpWav],
            { timeoutMs: timeoutSec * 1000 },
          ).catch(() => {});
        }
      }

      if (!fs.existsSync(tmpWav) || fs.statSync(tmpWav).size < 64) {
        return { ok: false, transcript: '', onDevice: true, detail: 'No audio captured from microphone.' };
      }

      if (whisperUrl) {
        const audioBuf = fs.readFileSync(tmpWav);
        const form = new FormData();
        form.append('file', new Blob([audioBuf], { type: 'audio/wav' }), 'speech.wav');
        form.append('language', langCode);
        form.append('response_format', 'json');
        const resp = await fetch(whisperUrl, {
          method: 'POST',
          body: form,
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });
        if (!resp.ok) {
          return { ok: false, transcript: '', onDevice: true, detail: `Local whisper server HTTP ${resp.status}` };
        }
        const data = (await resp.json()) as { text?: string };
        const transcript = String(data.text ?? '').trim();
        return {
          ok: Boolean(transcript),
          transcript,
          onDevice: true,
          detail: transcript ? 'Completed (loopback whisper-server)' : 'No speech detected',
        };
      }

      // Local whisper-cli fallback
      const cliArgs = ['-f', tmpWav, '-l', langCode, '-nt'];
      if (whisperModel) cliArgs.unshift('-m', whisperModel);
      const { stdout } = await this.runner(this.caps.whisperCli!, cliArgs, { timeoutMs: 20000 });
      const transcript = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('['))
        .join(' ')
        .trim();
      return {
        ok: Boolean(transcript),
        transcript,
        onDevice: true,
        detail: transcript ? 'Completed (local whisper-cli)' : 'No speech detected',
      };
    } catch (err) {
      return {
        ok: false,
        transcript: '',
        onDevice: true,
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      fs.rmSync(tmpWav, { force: true });
    }
  }

  async requestConfirm(intent: string, reason: string, timeoutSec = 30): Promise<boolean> {
    const title = this.language === 'en' ? 'linengdive — Confirm Risky Action' : 'linengdive — 高危桌面操作确认';
    const text = `${intent}\n\n${reason}`;
    if (this.caps.zenity) {
      try {
        await this.runner(
          this.caps.zenity,
          ['--question', '--title', title, '--text', text, '--timeout', String(Math.max(5, timeoutSec))],
          { timeoutMs: (Math.max(5, timeoutSec) + 5) * 1000 },
        );
        return true;
      } catch {
        return false;
      }
    }
    if (this.caps.kdialog) {
      try {
        await this.runner(
          this.caps.kdialog,
          ['--title', title, '--yesno', text],
          { timeoutMs: (Math.max(5, timeoutSec) + 5) * 1000 },
        );
        return true;
      } catch {
        return false;
      }
    }
    // Fail-closed when no native GUI dialog tool is available
    return false;
  }

  async drawOverlay(annotation: OverlayAnnotation): Promise<void> {
    if (annotation.kind === 'clear' || !this.caps.notifySend || this.caps.sessionType === 'headless') return;
    const msg = annotation.label || `Target (${annotation.rect?.x ?? annotation.toX ?? 0}, ${annotation.rect?.y ?? annotation.toY ?? 0})`;
    await this.runner(this.caps.notifySend, ['-t', String(annotation.durationMs ?? 3000), 'linengdive Guide', msg]).catch(() => {});
  }

  async updateHUD(state: string, text: string, _costUsd?: number): Promise<void> {
    if (!this.caps.notifySend || this.caps.sessionType === 'headless') return;
    if (state === 'confirming' || state === 'stopped' || state === 'error') {
      await this.runner(this.caps.notifySend, ['-t', '2500', `linengdive [${state}]`, text]).catch(() => {});
    }
  }

  close(): void {
    this.removeAllListeners();
  }
}
