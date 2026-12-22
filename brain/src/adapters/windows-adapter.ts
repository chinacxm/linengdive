import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import type {
  AppLanguage,
  BackgroundActionParams,
  CaptureFrame,
  DesktopContext,
  LinengDiveConfig,
  LocalSpeechResult,
  NativeAdapter,
  OverlayAnnotation,
  PermissionStatus,
} from '../types.ts';

export function toWindowsSendKeys(keys: string[]): string | null {
  if (!Array.isArray(keys) || keys.length === 0) return null;
  let mods = '';
  let main = '';
  const specialMap: Record<string, string> = {
    tab: '{TAB}',
    enter: '{ENTER}',
    return: '{ENTER}',
    esc: '{ESC}',
    escape: '{ESC}',
    left: '{LEFT}',
    right: '{RIGHT}',
    up: '{UP}',
    down: '{DOWN}',
    backspace: '{BS}',
    delete: '{DEL}',
    space: ' ',
    '[': '{[}',
    ']': '{]}',
  };
  for (const raw of keys) {
    const k = raw.trim().toLowerCase();
    if (!k) continue;
    if (k === 'ctrl' || k === 'control' || k === 'cmd' || k === 'command') {
      if (!mods.includes('^')) mods += '^';
    } else if (k === 'shift') {
      if (!mods.includes('+')) mods += '+';
    } else if (k === 'alt' || k === 'option') {
      if (!mods.includes('%')) mods += '%';
    } else if (specialMap[k]) {
      main = specialMap[k];
    } else if (/^f([1-9]|1[0-2])$/.test(k)) {
      main = `{${k.toUpperCase()}}`;
    } else if (/^[a-z0-9]$/.test(k)) {
      main = k;
    } else {
      return null;
    }
  }
  return main ? `${mods}${main}` : null;
}

const execFileAsync = promisify(execFile);

export interface PowerShellRunner {
  (script: string, opts?: { timeoutMs?: number; env?: Record<string, string> }): Promise<string>;
}

/**
 * Encodes a PowerShell script as UTF-16LE Base64 for `-EncodedCommand` so no
 * user string, quote, or `$` variable ever undergoes shell interpolation.
 */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export async function runPowerShell(
  script: string,
  opts: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<string> {
  const encoded = encodePowerShellCommand(script);
  const env = { ...process.env, ...(opts.env ?? {}) };
  const binary = process.env.LINENGDIVE_POWERSHELL || 'powershell.exe';
  const { stdout } = await execFileAsync(
    binary,
    ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      timeout: opts.timeoutMs ?? 15000,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      env,
    },
  );
  return stdout.trim();
}

const PERSISTENT_PS_HOST = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue
Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue
Add-Type -AssemblyName System.Drawing -ErrorAction SilentlyContinue
Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LDWin32 {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int idx);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr e);
}
"@
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if (-not $line.Trim()) { continue }
  try {
    $req = $line | ConvertFrom-Json
    if ($req.env) {
      foreach ($p in $req.env.PSObject.Properties) {
        [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value, 'Process')
      }
    }
    $code = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$req.scriptB64))
    $out = (& ([scriptblock]::Create($code)) | Out-String).Trim()
    $outB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($out))
    [Console]::Out.WriteLine((@{ ok = $true; outB64 = $outB64 } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  } catch {
    $errB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($_.Exception.Message))
    [Console]::Out.WriteLine((@{ ok = $false; errB64 = $errB64 } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
`;

/**
 * Long-lived warm PowerShell STA worker that compiles Win32 & UIAutomation assemblies ONCE
 * at startup, eliminating 250-500ms cold process & `Add-Type` overhead on every desktop step.
 */
export class PersistentPowerShellSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private spawnCount = 0;
  private active: {
    resolve: (out: string) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly binary: string;
  private readonly args: string[];

  constructor(opts?: { binary?: string; args?: string[] }) {
    this.binary = opts?.binary ?? process.env.LINENGDIVE_POWERSHELL ?? 'powershell.exe';
    this.args = opts?.args ?? [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShellCommand(PERSISTENT_PS_HOST),
    ];
  }

  getSpawnCount(): number {
    return this.spawnCount;
  }

  private setReferenced(referenced: boolean): void {
    if (!this.child) return;
    if (referenced) {
      this.child.ref();
      (this.child.stdin as unknown as { ref?: () => void })?.ref?.();
      (this.child.stdout as unknown as { ref?: () => void })?.ref?.();
      (this.child.stderr as unknown as { ref?: () => void })?.ref?.();
    } else {
      this.child.unref();
      (this.child.stdin as unknown as { unref?: () => void })?.unref?.();
      (this.child.stdout as unknown as { unref?: () => void })?.unref?.();
      (this.child.stderr as unknown as { unref?: () => void })?.unref?.();
    }
  }

  private ensureSpawned(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      return this.child;
    }
    const child = spawn(this.binary, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.spawnCount += 1;
    this.buffer = '';
    this.setReferenced(false);

    child.stdout.on('data', (chunk) => {
      this.buffer += String(chunk);
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line && this.active) {
          this.handleResponseLine(line);
        }
        nl = this.buffer.indexOf('\n');
      }
    });

    child.once('close', (code) => {
      this.child = null;
      if (this.active) {
        const cur = this.active;
        this.active = null;
        clearTimeout(cur.timer);
        cur.reject(new Error(`Persistent PowerShell exited (code=${code})`));
      }
    });

    child.once('error', (err) => {
      this.child = null;
      if (this.active) {
        const cur = this.active;
        this.active = null;
        clearTimeout(cur.timer);
        cur.reject(err);
      }
    });

    return child;
  }

  private handleResponseLine(line: string): void {
    const cur = this.active;
    if (!cur) return;
    try {
      const parsed = JSON.parse(line) as { ok?: boolean; outB64?: string; errB64?: string };
      if (typeof parsed.ok !== 'boolean') return;
      this.active = null;
      clearTimeout(cur.timer);
      this.setReferenced(false);
      if (parsed.ok) {
        const text = Buffer.from(parsed.outB64 ?? '', 'base64').toString('utf8');
        cur.resolve(text.trim());
      } else {
        const msg = Buffer.from(parsed.errB64 ?? '', 'base64').toString('utf8');
        cur.reject(new Error(msg || 'PowerShell script failed'));
      }
    } catch {
      // ignore non-JSON banner lines
    }
  }

  exec(script: string, opts: { timeoutMs?: number; env?: Record<string, string> } = {}): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? 15000;
    const task = async (): Promise<string> => {
      const child = this.ensureSpawned();
      const payload = JSON.stringify({
        scriptB64: Buffer.from(script, 'utf8').toString('base64'),
        env: opts.env ?? {},
      });
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.active) {
            this.active = null;
            this.close();
            reject(new Error(`Persistent PowerShell timed out after ${timeoutMs}ms`));
          }
        }, timeoutMs);
        this.active = { resolve, reject, timer };
        this.setReferenced(true);
        child.stdin.write(payload + '\n', 'utf8', (err) => {
          if (err && this.active) {
            const cur = this.active;
            this.active = null;
            clearTimeout(cur.timer);
            this.setReferenced(false);
            reject(err);
          }
        });
      });
    };
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  close(): void {
    if (this.active) {
      clearTimeout(this.active.timer);
      this.active = null;
    }
    if (this.child) {
      try {
        this.child.stdin.end();
      } catch {
        // ignore closed pipe
      }
      this.child.kill();
      this.child = null;
    }
  }
}

/**
 * Native Windows 10/11 Desktop Adapter powered by a warm persistent PowerShell STA session
 * + .NET UI Automation + Win32 User32 (with graceful fallback to one-shot `runPowerShell`).
 */
export class WindowsNativeAdapter extends EventEmitter implements NativeAdapter {
  private readonly customRunner?: PowerShellRunner;
  private warmSession: PersistentPowerShellSession | null = null;
  private blacklist: string[];
  private language: AppLanguage;
  private aborted = false;

  constructor(
    config: Pick<LinengDiveConfig, 'appBlacklist' | 'language'>,
    runner?: PowerShellRunner,
  ) {
    super();
    this.blacklist = [...(config.appBlacklist ?? [])];
    this.language = config.language ?? 'zh';
    this.customRunner = runner;
  }

  private async runScript(
    script: string,
    opts: { timeoutMs?: number; env?: Record<string, string>; forceOneShot?: boolean } = {},
  ): Promise<string> {
    if (this.customRunner) {
      return this.customRunner(script, opts);
    }
    if (opts.forceOneShot) {
      return runPowerShell(script, opts);
    }
    if (!this.warmSession) {
      this.warmSession = new PersistentPowerShellSession();
    }
    try {
      return await this.warmSession.exec(script, opts);
    } catch {
      this.warmSession?.close();
      this.warmSession = null;
      return runPowerShell(script, opts);
    }
  }

  private ensureNotAborted(): void {
    if (this.aborted) {
      throw new Error('Execution aborted by emergency stop');
    }
  }

  async ping(): Promise<boolean> {
    if (process.platform !== 'win32' && !this.customRunner) return false;
    try {
      const out = await this.runScript('Write-Output "OK"', { timeoutMs: 6000 });
      return out.includes('OK');
    } catch {
      return false;
    }
  }

  async getPermissions(): Promise<PermissionStatus> {
    const ok = await this.ping();
    return {
      accessibility: ok,
      screenRecording: ok,
      microphone: ok,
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

  async releaseHeldInputs(): Promise<void> {
    this.aborted = true;
    const script = `
if (-not ('LDWin32' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LDWin32 {
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr e);
}
"@
}
[LDWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
[LDWin32]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)
foreach ($vk in @(0x10, 0x11, 0x12, 0x5B, 0x5C)) {
  [LDWin32]::keybd_event([byte]$vk, 0, 0x0002, [UIntPtr]::Zero)
}
`;
    await this.runScript(script, { timeoutMs: 4000 }).catch(() => {});
  }

  async getContext(): Promise<DesktopContext> {
    const start = Date.now();
    const script = `
$ErrorActionPreference = 'SilentlyContinue'
if (-not ('System.Windows.Automation.AutomationElement' -as [type])) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
}
if (-not ('LDWin32' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LDWin32 {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int idx);
}
"@
}
$hwnd = [LDWin32]::GetForegroundWindow()
$pidOut = [uint32]0
[void][LDWin32]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
$sb = New-Object System.Text.StringBuilder 512
[void][LDWin32]::GetWindowText($hwnd, $sb, 512)
$rect = New-Object LDWin32+RECT
[void][LDWin32]::GetWindowRect($hwnd, [ref]$rect)
$proc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue
$appName = if ($proc) { $proc.ProcessName } else { 'Desktop' }
$bundleId = if ($proc) { "$($proc.ProcessName.ToLower()).exe" } else { 'windows.desktop' }
$dw = [Math]::Max(1, [LDWin32]::GetSystemMetrics(0))
$dh = [Math]::Max(1, [LDWin32]::GetSystemMetrics(1))
$nodes = @()
if ($hwnd -ne [IntPtr]::Zero) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($root) {
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $idx = 0
    for ($i = 0; $i -lt $all.Count -and $nodes.Count -lt 100; $i++) {
      $el = $all.Item($i)
      $cur = $el.Current
      if ($cur.IsOffscreen) { continue }
      $r = $cur.BoundingRectangle
      if ([double]::IsInfinity($r.Width) -or [double]::IsNaN($r.Width) -or $r.Width -le 1 -or $r.Height -le 1) { continue }
      $title = if ($cur.IsPassword) { '' } else { [string]$cur.Name }
      $role = if ($cur.ControlType) { $cur.ControlType.ProgrammaticName -replace '^ControlType\.', 'UIA' } else { 'UIAElement' }
      if (-not $title -and $role -notmatch 'Button|Edit|CheckBox|TabItem|MenuItem|Hyperlink|ComboBox') { continue }
      $idx++
      $nodes += [PSCustomObject]@{
        id = "uia_$idx"
        role = $role
        title = $title
        value = $null
        description = $null
        enabled = [bool]$cur.IsEnabled
        focused = [bool]$cur.HasKeyboardFocus
        frame = @{ x = [Math]::Round($r.X); y = [Math]::Round($r.Y); width = [Math]::Round($r.Width); height = [Math]::Round($r.Height) }
        children = @()
      }
    }
  }
}
$result = [PSCustomObject]@{
  appName = $appName
  bundleId = $bundleId
  pid = [int]$pidOut
  windowTitle = $sb.ToString()
  windowFrame = @{ x = $rect.Left; y = $rect.Top; width = [Math]::Max(1, $rect.Right - $rect.Left); height = [Math]::Max(1, $rect.Bottom - $rect.Top) }
  displayWidth = $dw
  displayHeight = $dh
  axNodes = $nodes
  nodeCount = $nodes.Count
}
$result | ConvertTo-Json -Depth 6 -Compress
`;
    const raw = await this.runScript(script, { timeoutMs: 12000 });
    const parsed = JSON.parse(raw) as Omit<DesktopContext, 'extractDurationMs'>;
    return {
      ...parsed,
      axNodes: Array.isArray(parsed.axNodes) ? parsed.axNodes : [],
      extractDurationMs: Date.now() - start,
    };
  }

  async captureFrame(opts: { maxDimension?: number; activeWindowOnly?: boolean } = {}): Promise<CaptureFrame> {
    this.ensureNotAborted();
    const ctx = await this.getContext();
    const blLower = this.blacklist.map((b) => b.toLowerCase());
    if (
      blLower.includes(ctx.bundleId.toLowerCase()) ||
      blLower.includes(ctx.appName.toLowerCase())
    ) {
      throw new Error(`Screen capture blocked by privacy blacklist: ${ctx.bundleId}`);
    }

    const maxDim = Math.max(320, opts.maxDimension ?? 1280);
    const activeOnly = Boolean(opts.activeWindowOnly && ctx.windowFrame && ctx.windowFrame.width > 10);
    const sx = activeOnly && ctx.windowFrame ? ctx.windowFrame.x : 0;
    const sy = activeOnly && ctx.windowFrame ? ctx.windowFrame.y : 0;
    const sw = activeOnly && ctx.windowFrame ? ctx.windowFrame.width : ctx.displayWidth;
    const sh = activeOnly && ctx.windowFrame ? ctx.windowFrame.height : ctx.displayHeight;

    const script = `
if (-not ('System.Drawing.Bitmap' -as [type])) { Add-Type -AssemblyName System.Drawing }
$sx = [int]$env:LD_SX; $sy = [int]$env:LD_SY; $sw = [Math]::Max(1, [int]$env:LD_SW); $sh = [Math]::Max(1, [int]$env:LD_SH)
$maxDim = [int]$env:LD_MAXDIM
$bmp = New-Object System.Drawing.Bitmap($sw, $sh)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($sx, $sy, 0, 0, (New-Object System.Drawing.Size($sw, $sh)))
$g.Dispose()
$scale = [Math]::Min(1.0, [Math]::Min($maxDim / [double]$sw, $maxDim / [double]$sh))
$tw = [Math]::Max(1, [int][Math]::Round($sw * $scale))
$th = [Math]::Max(1, [int][Math]::Round($sh * $scale))
$outBmp = if ($scale -lt 0.999) {
  $resized = New-Object System.Drawing.Bitmap($tw, $th)
  $rg = [System.Drawing.Graphics]::FromImage($resized)
  $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $rg.DrawImage($bmp, 0, 0, $tw, $th)
  $rg.Dispose()
  $bmp.Dispose()
  $resized
} else { $bmp }
$ms = New-Object System.IO.MemoryStream
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]70)
$outBmp.Save($ms, $codec, $ep)
$outBmp.Dispose()
$bytes = $ms.ToArray()
$ms.Dispose()
[PSCustomObject]@{ width = $tw; height = $th; b64 = [Convert]::ToBase64String($bytes) } | ConvertTo-Json -Compress
`;
    const raw = await this.runScript(script, {
      timeoutMs: 12000,
      env: {
        LD_SX: String(sx),
        LD_SY: String(sy),
        LD_SW: String(sw),
        LD_SH: String(sh),
        LD_MAXDIM: String(maxDim),
      },
    });
    const parsed = JSON.parse(raw) as { width: number; height: number; b64: string };
    const buf = Buffer.from(parsed.b64, 'base64');
    return {
      jpegBase64: parsed.b64,
      width: parsed.width,
      height: parsed.height,
      sourceRect: { x: sx, y: sy, width: sw, height: sh },
      byteSize: buf.length,
      frameHash: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16),
      excludedBundleIds: [...this.blacklist],
    };
  }

  async click(
    x: number,
    y: number,
    button: 'left' | 'right' = 'left',
    clickCount = 1,
    calmMs = 300,
  ): Promise<void> {
    this.ensureNotAborted();
    const script = `
if (-not ('LDClick' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LDClick {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
}
"@
}
$calm = [int]$env:LD_CALM_MS
if ($calm -gt 0) {
  $p0 = New-Object LDClick+POINT
  [void][LDClick]::GetCursorPos([ref]$p0)
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $calm) {
    $p1 = New-Object LDClick+POINT
    [void][LDClick]::GetCursorPos([ref]$p1)
    $dist = [Math]::Sqrt([Math]::Pow($p1.X - $p0.X, 2) + [Math]::Pow($p1.Y - $p0.Y, 2))
    if ($dist -ge 3.0) {
      Write-Output "CALM_ABORT"
      return
    }
    Start-Sleep -Milliseconds 15
  }
}
[void][LDClick]::SetCursorPos([int]$env:LD_X, [int]$env:LD_Y)
$down = if ($env:LD_BTN -eq 'right') { 0x0008 } else { 0x0002 }
$up   = if ($env:LD_BTN -eq 'right') { 0x0010 } else { 0x0004 }
$cnt  = [Math]::Max(1, [int]$env:LD_CNT)
for ($i = 0; $i -lt $cnt; $i++) {
  [LDClick]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 20
  [LDClick]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($i + 1 -lt $cnt) { Start-Sleep -Milliseconds 60 }
}
Write-Output "OK"
`;
    const out = await this.runScript(script, {
      timeoutMs: Math.max(5000, calmMs + 4000),
      env: {
        LD_X: String(Math.round(x)),
        LD_Y: String(Math.round(y)),
        LD_BTN: button,
        LD_CNT: String(clickCount),
        LD_CALM_MS: String(Math.max(0, calmMs)),
      },
    });
    if (out.includes('CALM_ABORT')) {
      this.aborted = true;
      this.emit('safety.emergency_stop', { reason: 'calm_guard_user_moved' });
      throw new Error('Calm guard cancelled click: physical cursor moved >= 3px');
    }
  }

  async typeText(text: string): Promise<void> {
    this.ensureNotAborted();
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const script = `
if (-not ('System.Windows.Forms.Clipboard' -as [type])) { Add-Type -AssemblyName System.Windows.Forms }
$bytes = [Convert]::FromBase64String($env:LD_TEXT_B64)
$txt = [System.Text.Encoding]::UTF8.GetString($bytes)
[System.Windows.Forms.Clipboard]::SetText($txt)
Start-Sleep -Milliseconds 30
[System.Windows.Forms.SendKeys]::SendWait('^v')
`;
    await this.runScript(script, { timeoutMs: 8000, env: { LD_TEXT_B64: b64 } });
  }

  async scroll(deltaY: number, deltaX = 0): Promise<void> {
    this.ensureNotAborted();
    const script = `
if (-not ('LDScroll' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LDScroll {
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, UIntPtr e);
}
"@
}
$dy = [int]$env:LD_DY; $dx = [int]$env:LD_DX
if ($dy -ne 0) { [LDScroll]::mouse_event(0x0800, 0, 0, $dy, [UIntPtr]::Zero) }
if ($dx -ne 0) { [LDScroll]::mouse_event(0x1000, 0, 0, $dx, [UIntPtr]::Zero) }
`;
    await this.runScript(script, {
      timeoutMs: 5000,
      env: { LD_DY: String(Math.round(deltaY)), LD_DX: String(Math.round(deltaX)) },
    });
  }

  async requestConfirm(intent: string, reason: string, timeoutSec = 30): Promise<boolean> {
    const title = this.language === 'en' ? 'linengdive — Confirm Risky Action' : 'linengdive — 高危桌面操作确认';
    const okLabel = this.language === 'en' ? 'Confirm' : '确认执行';
    const cancelLabel = this.language === 'en' ? 'Cancel' : '取消';
    const script = `
if (-not ('System.Windows.Forms.Form' -as [type])) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
}
$form = New-Object System.Windows.Forms.Form
$form.Text = $env:LD_TITLE
$form.Width = 420; $form.Height = 200
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false; $form.MinimizeBox = $false
$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = "$($env:LD_INTENT)\`n\`n$($env:LD_REASON)"
$lbl.SetBounds(16, 16, 376, 95)
$form.Controls.Add($lbl)
$btnOk = New-Object System.Windows.Forms.Button
$btnOk.Text = $env:LD_OK; $btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK
$btnOk.SetBounds(290, 120, 100, 32)
$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = $env:LD_CANCEL; $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$btnCancel.SetBounds(180, 120, 100, 32)
$form.Controls.Add($btnOk); $form.Controls.Add($btnCancel)
$form.CancelButton = $btnCancel
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(5, [int]$env:LD_TIMEOUT) * 1000
$timer.Add_Tick({ $timer.Stop(); $form.DialogResult = [System.Windows.Forms.DialogResult]::Cancel; $form.Close() })
$timer.Start()
$res = $form.ShowDialog()
$timer.Stop()
if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output "APPROVED" } else { Write-Output "DENIED" }
`;
    try {
      const out = await this.runScript(script, {
        timeoutMs: (Math.max(5, timeoutSec) + 5) * 1000,
        env: {
          LD_TITLE: title,
          LD_INTENT: intent,
          LD_REASON: reason,
          LD_OK: okLabel,
          LD_CANCEL: cancelLabel,
          LD_TIMEOUT: String(timeoutSec),
        },
      });
      return out.includes('APPROVED');
    } catch {
      return false;
    }
  }

  async drawOverlay(annotation: OverlayAnnotation): Promise<void> {
    if (annotation.kind === 'clear' || !annotation.rect) return;
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.BackColor = [System.Drawing.Color]::Magenta
$form.TransparencyKey = [System.Drawing.Color]::Magenta
$form.StartPosition = 'Manual'
$form.Bounds = New-Object System.Drawing.Rectangle([int]$env:LD_X, [int]$env:LD_Y, [Math]::Max(24,[int]$env:LD_W), [Math]::Max(24,[int]$env:LD_H))
$form.Add_Paint({
  param($s,$e)
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::Orange, 3)
  $e.Graphics.DrawRectangle($pen, 1, 1, $s.Width - 3, $s.Height - 3)
  $pen.Dispose()
})
$t = New-Object System.Windows.Forms.Timer
$t.Interval = [Math]::Min(6000, [Math]::Max(800, [int]$env:LD_DUR))
$t.Add_Tick({ $t.Stop(); $form.Close() })
$t.Start()
[void]$form.ShowDialog()
`;
    // Run modal overlay window asynchronously in background one-shot so it doesn't block the warm UIA worker
    void this.runScript(script, {
      timeoutMs: 8000,
      forceOneShot: true,
      env: {
        LD_X: String(Math.round(annotation.rect.x)),
        LD_Y: String(Math.round(annotation.rect.y)),
        LD_W: String(Math.round(annotation.rect.width)),
        LD_H: String(Math.round(annotation.rect.height)),
        LD_DUR: String(annotation.durationMs ?? 2500),
      },
    }).catch(() => {});
  }

  async performBackgroundAction(params: BackgroundActionParams): Promise<boolean> {
    this.ensureNotAborted();
    const script = `
$ErrorActionPreference = 'SilentlyContinue'
if (-not ('System.Windows.Automation.AutomationElement' -as [type])) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
}
if (-not ('LDWin32' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LDWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
}
$hwnd = [LDWin32]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { Write-Output "BG_FAIL"; exit 0 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
if (-not $root) { Write-Output "BG_FAIL"; exit 0 }
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$targetId = [string]$env:LD_BG_ID
$targetTitle = [string]$env:LD_BG_TITLE
$targetRole = [string]$env:LD_BG_ROLE
$kind = [string]$env:LD_BG_KIND
$text = [string]$env:LD_BG_TEXT
$matched = $null
$idx = 0
for ($i = 0; $i -lt $all.Count; $i++) {
  $el = $all.Item($i)
  $cur = $el.Current
  if ($cur.IsOffscreen) { continue }
  $r = $cur.BoundingRectangle
  if ([double]::IsInfinity($r.Width) -or [double]::IsNaN($r.Width) -or $r.Width -le 1 -or $r.Height -le 1) { continue }
  $title = if ($cur.IsPassword) { '' } else { [string]$cur.Name }
  $role = if ($cur.ControlType) { $cur.ControlType.ProgrammaticName -replace '^ControlType\\.', 'UIA' } else { 'UIAElement' }
  if (-not $title -and $role -notmatch 'Button|Edit|CheckBox|TabItem|MenuItem|Hyperlink|ComboBox') { continue }
  $idx++
  $id = "uia_$idx"
  if ($targetId -and $id -eq $targetId) { $matched = $el; break }
  if (-not $matched -and $targetTitle -and $title -eq $targetTitle) {
    if (-not $targetRole -or $role -eq $targetRole) { $matched = $el }
  }
}
if (-not $matched -or $matched.Current.IsPassword) { Write-Output "BG_FAIL"; exit 0 }
$done = $false
if ($kind -eq 'type') {
  $vp = $null
  if ($matched.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    $vp.SetValue($text)
    $done = $true
  }
} else {
  $ip = $null
  $tp = $null
  $sp = $null
  if ($matched.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
    $ip.Invoke(); $done = $true
  } elseif ($matched.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
    $tp.Toggle(); $done = $true
  } elseif ($matched.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {
    $sp.Select(); $done = $true
  }
}
if ($done) { Write-Output "BG_OK" } else { Write-Output "BG_FAIL" }
`;
    try {
      const out = await this.runScript(script, {
        timeoutMs: 8000,
        env: {
          LD_BG_ID: params.nodeId ?? '',
          LD_BG_TITLE: params.title ?? '',
          LD_BG_ROLE: params.role ?? '',
          LD_BG_KIND: params.actionKind,
          LD_BG_TEXT: params.text ?? '',
        },
      });
      return out.includes('BG_OK');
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
    const script = `
$ErrorActionPreference = 'Stop'
$name = [string]$env:LD_OPEN_APP
$aliases = @{
  'calculator' = 'calc.exe'
  'notepad' = 'notepad.exe'
  'explorer' = 'explorer.exe'
  'file explorer' = 'explorer.exe'
  'paint' = 'mspaint.exe'
}
$key = $name.ToLowerInvariant()
$target = if ($aliases.ContainsKey($key)) { $aliases[$key] } else { $name }
try {
  Start-Process -FilePath $target | Out-Null
  Write-Output "APP_OK"
} catch {
  Write-Output "APP_FAIL"
}
`;
    try {
      const out = await this.runScript(script, {
        timeoutMs: 6000,
        env: { LD_OPEN_APP: trimmed },
      });
      return out.includes('APP_OK');
    } catch {
      return false;
    }
  }

  async pressHotkey(keys: string[]): Promise<void> {
    this.ensureNotAborted();
    const sendSeq = toWindowsSendKeys(keys);
    if (!sendSeq) {
      throw new Error(`Unsupported Windows hotkey sequence: ${keys.join('+')}`);
    }
    const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:LD_SENDKEYS)
`;
    await this.runScript(script, {
      timeoutMs: 4000,
      env: { LD_SENDKEYS: sendSeq },
    });
  }

  async listenOnce(opts?: { timeoutSec?: number; language?: AppLanguage }): Promise<LocalSpeechResult> {
    this.ensureNotAborted();
    const timeoutSec = Math.max(3, Math.min(20, opts?.timeoutSec ?? 7));
    const locale = (opts?.language ?? this.language) === 'en' ? 'en-US' : 'zh-CN';
    const script = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $rec = $null
  try {
    $ci = New-Object System.Globalization.CultureInfo($env:LD_SPEECH_LOCALE)
    $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine($ci)
  } catch {
    $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  }
  $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $rec.SetInputToDefaultAudioDevice()
  $res = $rec.Recognize([TimeSpan]::FromSeconds([int]$env:LD_SPEECH_SEC))
  $rec.Dispose()
  if ($res -and $res.Text) {
    [PSCustomObject]@{ ok = $true; transcript = [string]$res.Text; onDevice = $true; detail = 'Completed (System.Speech)' } | ConvertTo-Json -Compress
  } else {
    [PSCustomObject]@{ ok = $false; transcript = ''; onDevice = $true; detail = 'No speech detected' } | ConvertTo-Json -Compress
  }
} catch {
  [PSCustomObject]@{ ok = $false; transcript = ''; onDevice = $true; detail = $_.Exception.Message } | ConvertTo-Json -Compress
}
`;
    try {
      const raw = await this.runScript(script, {
        timeoutMs: (timeoutSec + 6) * 1000,
        forceOneShot: true,
        env: {
          LD_SPEECH_SEC: String(timeoutSec),
          LD_SPEECH_LOCALE: locale,
        },
      });
      return JSON.parse(raw) as LocalSpeechResult;
    } catch (err) {
      return {
        ok: false,
        transcript: '',
        onDevice: true,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async updateHUD(_state: string, _text: string, _costUsd?: number): Promise<void> {
    // Windows status is mirrored live in the local Admin Console (127.0.0.1:38420)
  }

  getWarmSpawnCount(): number {
    return this.warmSession?.getSpawnCount() ?? 0;
  }

  close(): void {
    this.warmSession?.close();
    this.warmSession = null;
    this.removeAllListeners();
  }
}
