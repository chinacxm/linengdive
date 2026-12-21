import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../src/config.ts';
import {
  deleteApiKeyFromKeychain,
  getCredentialStoreName,
  isKeychainSupported,
  readApiKeyFromKeychain,
  writeApiKeyToKeychain,
} from '../src/keychain.ts';
import { UnixIPCClient } from '../src/ipc-client.ts';
import {
  LinuxNativeAdapter,
  WindowsNativeAdapter,
  createPlatformAdapter,
  getPlatformDisplayName,
} from '../src/platform-adapter.ts';
import { encodePowerShellCommand } from '../src/adapters/windows-adapter.ts';
import type { LinuxCapabilities } from '../src/adapters/linux-adapter.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

test('createPlatformAdapter dispatches macOS, Windows, and Linux native adapters cleanly', () => {
  const mac = createPlatformAdapter(DEFAULT_CONFIG, 'darwin');
  assert.ok(mac instanceof UnixIPCClient);

  const win = createPlatformAdapter(DEFAULT_CONFIG, 'win32');
  assert.ok(win instanceof WindowsNativeAdapter);

  const lin = createPlatformAdapter(DEFAULT_CONFIG, 'linux');
  assert.ok(lin instanceof LinuxNativeAdapter);

  assert.match(getPlatformDisplayName('darwin'), /macOS/);
  assert.match(getPlatformDisplayName('win32'), /Windows/);
  assert.match(getPlatformDisplayName('linux'), /Linux/);

  assert.equal(getCredentialStoreName('darwin'), 'macOS Keychain');
  assert.equal(getCredentialStoreName('win32'), 'Windows DPAPI (ProtectedData)');
  assert.equal(isKeychainSupported('darwin'), true);
  assert.equal(isKeychainSupported('win32'), true);
});

test('WindowsNativeAdapter handles UIA context, privacy blacklist, Calm abort, Confirm card, and Unicode typing safely', async () => {
  const encoded = encodePowerShellCommand('Write-Output "OK"');
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), 'Write-Output "OK"');

  let activeBundle = 'notepad.exe';
  let clickResponse = 'OK';
  let confirmResponse = 'APPROVED';
  let lastEnv: Record<string, string> | undefined;

  const adapter = new WindowsNativeAdapter(
    { appBlacklist: ['1password.exe', 'keepassxc.exe'], language: 'zh' },
    async (script, opts) => {
      lastEnv = opts?.env;
      if (script.includes('Write-Output "OK"') && !script.includes('LDClick')) return 'OK';
      if (script.includes('GetForegroundWindow')) {
        return JSON.stringify({
          appName: activeBundle === '1password.exe' ? '1Password' : 'Notepad',
          bundleId: activeBundle,
          pid: 4242,
          windowTitle: 'Notes.txt',
          windowFrame: { x: 10, y: 20, width: 800, height: 600 },
          displayWidth: 1920,
          displayHeight: 1080,
          axNodes: [
            {
              id: 'uia_1',
              role: 'UIAButton',
              title: 'Save',
              enabled: true,
              focused: false,
              frame: { x: 40, y: 50, width: 80, height: 30 },
              children: [],
            },
          ],
          nodeCount: 1,
        });
      }
      if (script.includes('LDClick')) return clickResponse;
      if (script.includes('ShowDialog') && script.includes('APPROVED')) return confirmResponse;
      if (script.includes('LD_TEXT_B64')) return '';
      return '';
    },
  );

  assert.equal(await adapter.ping(), true);
  const ctx = await adapter.getContext();
  assert.equal(ctx.bundleId, 'notepad.exe');
  assert.equal(ctx.axNodes.length, 1);

  // Privacy blacklist blocks capture on 1Password
  activeBundle = '1password.exe';
  await assert.rejects(() => adapter.captureFrame(), /privacy blacklist/i);
  activeBundle = 'notepad.exe';

  // Unicode CJK typing passes UTF-8 Base64 via env (zero shell injection)
  await adapter.typeText('你好 linengdive $HOME "quote"');
  assert.equal(Buffer.from(lastEnv?.LD_TEXT_B64 ?? '', 'base64').toString('utf8'), '你好 linengdive $HOME "quote"');

  // Native Confirm card approve & deny
  confirmResponse = 'APPROVED';
  assert.equal(await adapter.requestConfirm('Delete file', 'High risk', 15), true);
  confirmResponse = 'DENIED';
  assert.equal(await adapter.requestConfirm('Delete file', 'High risk', 15), false);

  // 300ms Calm guard abort triggers emergency stop event
  let stopReason = '';
  adapter.on('safety.emergency_stop', (ev: { reason?: string }) => { stopReason = ev.reason ?? ''; });
  clickResponse = 'CALM_ABORT';
  await assert.rejects(() => adapter.click(100, 100, 'left', 1, 300), /Calm guard/);
  assert.equal(stopReason, 'calm_guard_user_moved');
});

test('LinuxNativeAdapter handles X11/AT-SPI context, blacklist fail-closed, Calm guard drift, and zenity Confirm', async () => {
  const mockCaps: LinuxCapabilities = {
    sessionType: 'x11',
    xdotool: '/usr/bin/xdotool',
    ydotool: null,
    wtype: null,
    xprop: '/usr/bin/xprop',
    grim: null,
    scrot: '/usr/bin/scrot',
    maim: null,
    importBin: null,
    gnomeScreenshot: null,
    zenity: '/usr/bin/zenity',
    kdialog: null,
    notifySend: '/usr/bin/notify-send',
    wlCopy: null,
    xclip: '/usr/bin/xclip',
    python3: '/usr/bin/python3',
    secretTool: '/usr/bin/secret-tool',
    audioRecord: '/usr/bin/pw-record',
  };

  let activeClass = '"firefox", "Firefox"';
  let cursorReads = 0;
  let simulateDrift = false;
  let zenityOk = true;
  const commands: string[] = [];

  const adapter = new LinuxNativeAdapter(
    { appBlacklist: ['keepassxc', '1password'], language: 'en' },
    {
      caps: mockCaps,
      runner: async (bin, args) => {
        commands.push(`${path.basename(bin)} ${args.join(' ')}`);
        if (bin.endsWith('xdotool') && args[0] === 'getactivewindow') return { stdout: '12345', stderr: '' };
        if (bin.endsWith('xdotool') && args[0] === 'getwindowpid') return { stdout: '999', stderr: '' };
        if (bin.endsWith('xdotool') && args[0] === 'getwindowname') return { stdout: 'GitHub', stderr: '' };
        if (bin.endsWith('xdotool') && args[0] === 'getwindowgeometry') {
          return { stdout: 'X=10\nY=20\nWIDTH=1200\nHEIGHT=800', stderr: '' };
        }
        if (bin.endsWith('xdotool') && args[0] === 'getdisplaygeometry') return { stdout: '1920 1080', stderr: '' };
        if (bin.endsWith('xprop')) return { stdout: `WM_CLASS(STRING) = ${activeClass}`, stderr: '' };
        if (bin.endsWith('python3')) {
          return {
            stdout: JSON.stringify([
              { id: 'atspi_1', role: 'push button', title: 'Sign in', enabled: true, focused: false, frame: { x: 50, y: 60, width: 90, height: 32 }, children: [] },
            ]),
            stderr: '',
          };
        }
        if (bin.endsWith('xdotool') && args[0] === 'getmouselocation') {
          cursorReads += 1;
          const x = simulateDrift && cursorReads > 1 ? 105 : 100;
          return { stdout: `X=${x}\nY=100\nSCREEN=0\nWINDOW=12345`, stderr: '' };
        }
        if (bin.endsWith('zenity')) {
          if (!zenityOk) throw new Error('User cancelled');
          return { stdout: '', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    },
  );

  const perms = await adapter.getPermissions();
  assert.deepEqual(perms, { accessibility: true, screenRecording: true, microphone: true });

  const ctx = await adapter.getContext();
  assert.equal(ctx.appName, 'Firefox');
  assert.equal(ctx.bundleId, 'firefox');
  assert.equal(ctx.nodeCount, 1);

  // Blacklisted KeePassXC blocks capture
  activeClass = '"keepassxc", "KeePassXC"';
  await assert.rejects(() => adapter.captureFrame(), /privacy blacklist/i);
  activeClass = '"firefox", "Firefox"';

  // Confirm card via zenity
  zenityOk = true;
  assert.equal(await adapter.requestConfirm('Delete branch', 'Risky', 10), true);
  zenityOk = false;
  assert.equal(await adapter.requestConfirm('Delete branch', 'Risky', 10), false);

  // Calm guard passes when stationary, aborts when cursor drifts >= 3px
  simulateDrift = false;
  cursorReads = 0;
  await adapter.click(200, 300, 'left', 1, 30);
  assert.ok(commands.some((c) => c.includes('xdotool mousemove --sync 200 300')));

  simulateDrift = true;
  cursorReads = 0;
  await assert.rejects(() => adapter.click(200, 300, 'left', 1, 80), /Calm guard/);
});

test('CLI doctor reports cross-platform fields and connect antigravity works in pure Node.js', () => {
  const cliPath = path.join(REPO_ROOT, 'scripts', 'cli.mjs');
  const doctorOut = execFileSync(process.execPath, [cliPath, 'doctor', '--json'], { encoding: 'utf8' });
  const report = JSON.parse(doctorOut) as {
    supportedPlatforms: string[];
    native: { adapterBackend: string; credentialStore: string };
  };
  assert.deepEqual(report.supportedPlatforms, ['darwin', 'win32', 'linux']);
  assert.ok(report.native.adapterBackend.length > 0);
  assert.ok(report.native.credentialStore.length > 0);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-agy-xplat-'));
  try {
    execFileSync(process.execPath, [cliPath, 'connect', 'antigravity', '--config-dir', tmpHome]);
    const installedManifest = path.join(tmpHome, '.gemini', 'config', 'plugins', 'linengdive', 'plugin.json');
    assert.equal(fs.existsSync(installedManifest), true);
    const installedServer = fs.readFileSync(
      path.join(tmpHome, '.gemini', 'config', 'plugins', 'linengdive', 'mcp-server', 'src', 'server.ts'),
      'utf8',
    );
    assert.match(installedServer, /\.\.\/\.\.\/brain\/src\/index\.ts/);

    execFileSync(process.execPath, [cliPath, 'disconnect', 'antigravity', '--config-dir', tmpHome]);
    assert.equal(fs.existsSync(installedManifest), false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

// Live OS integration test that executes on real GitHub Actions Windows runners
if (process.platform === 'win32') {
  test('Live Windows runner: warm PowerShell UIA worker + multi-slot Win32 DPAPI round-trip', async () => {
    const win = new WindowsNativeAdapter(DEFAULT_CONFIG);
    try {
      assert.equal(await win.ping(), true);
      const ctx = await win.getContext();
      assert.ok(ctx.displayWidth > 0 && ctx.displayHeight > 0);
      assert.equal(win.getWarmSpawnCount(), 1);
    } finally {
      win.close();
    }

    const saved = writeApiKeyToKeychain('sk-ant-dpapi-ci-test-123456', 'anthropic');
    assert.equal(saved, true);
    assert.equal(readApiKeyFromKeychain('anthropic'), 'sk-ant-dpapi-ci-test-123456');
    assert.equal(deleteApiKeyFromKeychain('anthropic'), true);
    assert.equal(readApiKeyFromKeychain('anthropic'), undefined);
  });
}
