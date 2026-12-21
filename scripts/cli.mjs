#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version || '0.5.0';

function resolveBinary(binary, platform = process.platform) {
  const home = os.homedir();
  const isWin = platform === 'win32';
  const dirs = isWin
    ? [
        ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : []),
        ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs')] : []),
        path.join(home, '.local', 'bin'),
        ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
      ]
    : [
        path.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
      ];
  const exts = isWin && !/\.(exe|cmd|bat|ps1)$/i.test(binary) ? ['.exe', '.cmd', '.bat', ''] : [''];
  const accessFlag = isWin ? fs.constants.F_OK : fs.constants.X_OK;
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const ext of exts) {
      const full = path.join(dir, `${binary}${ext}`);
      try {
        fs.accessSync(full, accessFlag);
        return full;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function getDefaultSocketPath() {
  return process.env.LINENGDIVE_SOCKET || (process.platform === 'win32' ? '\\\\.\\pipe\\linengdive' : '/tmp/linengdive.sock');
}

function getMcpServerEntry() {
  const serverPath = path.join(REPO_ROOT, 'plugin', 'mcp-server', 'src', 'server.ts');
  const nodeBin = process.execPath || resolveBinary('node') || 'node';
  return {
    command: nodeBin,
    args: ['--experimental-strip-types', serverPath],
    env: {
      LINENGDIVE_DATA_DIR: path.join(os.homedir(), '.linengdive'),
      LINENGDIVE_SOCKET: getDefaultSocketPath(),
    },
  };
}

function getHostTargets(baseHome = os.homedir()) {
  return {
    antigravity: {
      kind: 'plugin-dir',
      targetPath: path.join(baseHome, '.gemini', 'config', 'plugins', 'linengdive'),
    },
    'claude-code': {
      kind: 'json-mcp',
      targetPath: path.join(baseHome, '.claude.json'),
    },
    cursor: {
      kind: 'json-mcp',
      targetPath: path.join(baseHome, '.cursor', 'mcp.json'),
    },
    codex: {
      kind: 'toml-mcp',
      targetPath: path.join(baseHome, '.codex', 'config.toml'),
    },
  };
}

function checkHostConnected(host, baseHome = os.homedir()) {
  const target = getHostTargets(baseHome)[host];
  if (!target || !fs.existsSync(target.targetPath)) return false;
  if (target.kind === 'plugin-dir') {
    return fs.existsSync(path.join(target.targetPath, 'plugin.json'));
  }
  if (target.kind === 'json-mcp') {
    try {
      const parsed = JSON.parse(fs.readFileSync(target.targetPath, 'utf8'));
      return Boolean(parsed?.mcpServers?.linengdive);
    } catch {
      return false;
    }
  }
  if (target.kind === 'toml-mcp') {
    try {
      const raw = fs.readFileSync(target.targetPath, 'utf8');
      return /^\[mcp_servers\.linengdive\]/m.test(raw);
    } catch {
      return false;
    }
  }
  return false;
}

function formatCodexTomlBlock(entry) {
  const escapedCmd = entry.command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const escapedArgs = entry.args
    .map((a) => `"${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join(', ');
  const escapedDataDir = entry.env.LINENGDIVE_DATA_DIR.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const escapedSock = entry.env.LINENGDIVE_SOCKET.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return [
    '# BEGIN linengdive MCP',
    '[mcp_servers.linengdive]',
    `command = "${escapedCmd}"`,
    `args = [${escapedArgs}]`,
    '',
    '[mcp_servers.linengdive.env]',
    `LINENGDIVE_DATA_DIR = "${escapedDataDir}"`,
    `LINENGDIVE_SOCKET = "${escapedSock}"`,
    '# END linengdive MCP',
  ].join('\n');
}

function stripCodexTomlBlock(raw) {
  let out = raw.replace(/\n?# BEGIN linengdive MCP[\s\S]*?# END linengdive MCP\n?/g, '\n');
  out = out.replace(/\n?\[mcp_servers\.linengdive(?:\.env)?\][\s\S]*?(?=\n\[|$)/g, '');
  return out.trimEnd() + (out.trim() ? '\n' : '');
}

function inspectPlatformNative() {
  const platform = process.platform;
  if (platform === 'darwin') {
    const socketPath = getDefaultSocketPath();
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const lockPath = `/tmp/linengdive-${uid}.lock`;
    let socketMode = null;
    let socketExists = false;
    if (fs.existsSync(socketPath)) {
      socketExists = true;
      try {
        socketMode = '0' + (fs.statSync(socketPath).mode & 0o777).toString(8);
      } catch {
        socketMode = null;
      }
    }
    const candidates = [
      path.join(REPO_ROOT, 'linengdive.app', 'Contents', 'MacOS', 'linengdive'),
      path.join(REPO_ROOT, 'native', '.build', 'release', 'LinengDiveApp'),
      path.join(REPO_ROOT, 'native', '.build', 'debug', 'LinengDiveApp'),
    ];
    const binaryPath = candidates.find((p) => fs.existsSync(p)) || null;
    return {
      adapterBackend: 'macos-swift-ipc',
      credentialStore: 'macOS Keychain',
      binaryFound: Boolean(binaryPath),
      binaryPath,
      socketPath,
      socketExists,
      socketMode,
      lockPath,
      lockExists: fs.existsSync(lockPath),
    };
  }

  if (platform === 'win32') {
    const psBin = resolveBinary('powershell') || resolveBinary('pwsh');
    return {
      adapterBackend: 'windows-uia-win32',
      credentialStore: 'Windows DPAPI (ProtectedData)',
      binaryFound: Boolean(psBin),
      binaryPath: psBin,
      socketPath: getDefaultSocketPath(),
      socketExists: false,
      socketMode: null,
      tools: { powershell: Boolean(psBin) },
    };
  }

  // Linux (X11 / Wayland)
  const sessionType = process.env.WAYLAND_DISPLAY
    ? 'wayland'
    : process.env.DISPLAY
      ? 'x11'
      : 'headless';
  const tools = {
    xdotool: Boolean(resolveBinary('xdotool')),
    ydotool: Boolean(resolveBinary('ydotool')),
    wtype: Boolean(resolveBinary('wtype')),
    grim: Boolean(resolveBinary('grim')),
    scrot: Boolean(resolveBinary('scrot')),
    maim: Boolean(resolveBinary('maim')),
    import: Boolean(resolveBinary('import')),
    zenity: Boolean(resolveBinary('zenity')),
    kdialog: Boolean(resolveBinary('kdialog')),
    notifySend: Boolean(resolveBinary('notify-send')),
    secretTool: Boolean(resolveBinary('secret-tool')),
    python3: Boolean(resolveBinary('python3')),
  };
  return {
    adapterBackend: `linux-${sessionType}`,
    credentialStore: tools.secretTool ? 'Linux Secret Service (libsecret)' : 'Local File (0600)',
    binaryFound: tools.xdotool || tools.ydotool || tools.python3,
    binaryPath: resolveBinary('xdotool') || resolveBinary('ydotool') || resolveBinary('python3'),
    sessionType,
    tools,
  };
}

function runDoctor(asJson) {
  const dataDir = process.env.LINENGDIVE_DATA_DIR || path.join(os.homedir(), '.linengdive');
  const configPath = path.join(dataDir, 'config.json');
  let savedConfig = {};
  if (fs.existsSync(configPath)) {
    try {
      savedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      savedConfig = {};
    }
  }

  const nativeInfo = inspectPlatformNative();
  const clis = [
    { id: 'codex_cli', binary: 'codex', acpBinary: 'codex-acp', streaming: false },
    { id: 'gemini_cli', binary: 'gemini', builtInAcp: true, streaming: false },
    { id: 'agy_cli', binary: 'agy', streaming: true },
    { id: 'claude_cli', binary: 'claude', acpBinary: 'claude-agent-acp', streaming: true },
  ].map((c) => {
    const binPath = resolveBinary(c.binary);
    const acpSupported = Boolean(
      (c.builtInAcp && binPath) || (c.acpBinary && resolveBinary(c.acpBinary)),
    );
    return {
      id: c.id,
      binary: c.binary,
      installed: Boolean(binPath),
      path: binPath,
      streamingSupported: Boolean(binPath && c.streaming),
      acpSupported,
    };
  });

  const hosts = {};
  for (const h of ['antigravity', 'claude-code', 'codex', 'cursor']) {
    hosts[h] = {
      connected: checkHostConnected(h),
      targetPath: getHostTargets()[h].targetPath,
    };
  }

  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map((n) => Number(n || 0));
  const nodeOk = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 6);
  const report = {
    name: 'linengdive',
    version: VERSION,
    ok: nodeOk,
    supportedPlatforms: ['darwin', 'win32', 'linux'],
    runtime: {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      nodeOk,
    },
    native: nativeInfo,
    providers: {
      activeProvider: savedConfig.provider || process.env.LINENGDIVE_PROVIDER || 'gemini_cli',
      l1Model: savedConfig.l1Model || 'gemini-3.5-flash-lite',
      l2Model: savedConfig.l2Model || 'gemini-3.6-flash',
      privacyMode: savedConfig.privacyMode || 'hybrid',
      highRiskConfirm: savedConfig.highRiskConfirm ?? true,
      hasGeminiEnvKey: Boolean(process.env.GEMINI_API_KEY),
      hasAnthropicEnvKey: Boolean(process.env.ANTHROPIC_API_KEY),
      credentialStore: nativeInfo.credentialStore,
      keychainSupported: nativeInfo.credentialStore !== 'Local File (0600)',
      clis,
    },
    hosts,
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`linengdive doctor v${VERSION}`);
  console.log(`  Runtime : ${report.runtime.platform}/${report.runtime.arch} · Node ${report.runtime.nodeVersion} (${report.runtime.nodeOk ? 'OK' : 'NEED >=22.6.0'})`);
  console.log(`  Backend : ${nativeInfo.adapterBackend} · Secrets: ${nativeInfo.credentialStore}`);
  console.log(`  Native  : ${nativeInfo.binaryPath ? `OK (${nativeInfo.binaryPath})` : 'Missing platform backend tools'}`);
  if (nativeInfo.socketPath) {
    console.log(`  Socket  : ${nativeInfo.socketPath} (${nativeInfo.socketExists ? `listening, mode=${nativeInfo.socketMode}` : 'not running'})`);
  }
  if (nativeInfo.tools) {
    const installedTools = Object.entries(nativeInfo.tools)
      .filter(([, ok]) => ok)
      .map(([k]) => k)
      .join(', ');
    console.log(`  Tools   : ${installedTools || 'none detected (see HELP.md for Linux install command)'}`);
  }
  console.log(`  Provider: ${report.providers.activeProvider} (L1=${report.providers.l1Model}, L2=${report.providers.l2Model})`);
  console.log(`  API Env : GEMINI_API_KEY=${report.providers.hasGeminiEnvKey ? 'set' : 'unset'} · ANTHROPIC_API_KEY=${report.providers.hasAnthropicEnvKey ? 'set' : 'unset'}`);
  console.log('  CLIs    :');
  for (const c of clis) {
    const caps = [
      c.streamingSupported ? 'stream-json' : null,
      c.acpSupported ? 'ACP' : null,
    ].filter(Boolean).join(', ');
    console.log(`    - ${c.binary.padEnd(7)} : ${c.installed ? `OK (${c.path})${caps ? ` [${caps}]` : ''}` : 'not found'}`);
  }
  console.log('  Hosts   :');
  for (const [name, info] of Object.entries(hosts)) {
    console.log(`    - ${name.padEnd(12)} : ${info.connected ? 'connected' : 'not connected'} (${info.targetPath})`);
  }
}

function installAntigravityPluginCrossPlatform(targetDir) {
  fs.mkdirSync(path.join(targetDir, 'bin'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'plugin'), targetDir, { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'brain'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'brain', 'src'), path.join(targetDir, 'brain', 'src'), { recursive: true });

  // Rewrite relative brain import inside installed MCP server copy
  const serverPath = path.join(targetDir, 'mcp-server', 'src', 'server.ts');
  if (fs.existsSync(serverPath)) {
    const content = fs.readFileSync(serverPath, 'utf8').replace('../../../brain/src/index.ts', '../../brain/src/index.ts');
    fs.writeFileSync(serverPath, content, 'utf8');
  }

  // Copy macOS native binary if built
  if (process.platform === 'darwin') {
    for (const rel of ['native/.build/release/LinengDiveApp', 'native/.build/debug/LinengDiveApp']) {
      const candidate = path.join(REPO_ROOT, rel);
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, path.join(targetDir, 'bin', 'LinengDiveApp'));
        break;
      }
    }
  }
}

function runConnect(host, { dryRun, configDir, disconnect }) {
  const baseHome = configDir || os.homedir();
  const targets = getHostTargets(baseHome);
  const target = targets[host];
  if (!target) {
    console.error(`Unknown host "${host}". Supported hosts: ${Object.keys(targets).join(', ')}`);
    process.exit(1);
  }

  const action = disconnect ? 'disconnect' : 'connect';
  const entry = getMcpServerEntry();

  if (target.kind === 'plugin-dir') {
    if (dryRun) {
      console.log(JSON.stringify({ ok: true, dryRun: true, action, host, targetPath: target.targetPath }, null, 2));
      return;
    }
    if (disconnect) {
      fs.rmSync(target.targetPath, { recursive: true, force: true });
      console.log(`[linengdive] Disconnected ${host}: removed ${target.targetPath}`);
      return;
    }
    installAntigravityPluginCrossPlatform(target.targetPath);
    console.log(`[linengdive] Connected ${host} at ${target.targetPath}`);
    return;
  }

  if (target.kind === 'json-mcp') {
    let data = {};
    if (fs.existsSync(target.targetPath)) {
      data = JSON.parse(fs.readFileSync(target.targetPath, 'utf8'));
    }
    const mcpServers = { ...(data.mcpServers || {}) };
    if (disconnect) {
      delete mcpServers.linengdive;
    } else {
      mcpServers.linengdive = entry;
    }
    const updated = { ...data, mcpServers };
    if (dryRun) {
      console.log(
        JSON.stringify(
          { ok: true, dryRun: true, action, host, targetPath: target.targetPath, entry: disconnect ? null : entry },
          null,
          2,
        ),
      );
      return;
    }
    fs.mkdirSync(path.dirname(target.targetPath), { recursive: true });
    fs.writeFileSync(target.targetPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    console.log(`[linengdive] ${disconnect ? 'Disconnected' : 'Connected'} ${host}: ${target.targetPath}`);
    return;
  }

  if (target.kind === 'toml-mcp') {
    const existing = fs.existsSync(target.targetPath) ? fs.readFileSync(target.targetPath, 'utf8') : '';
    const cleaned = stripCodexTomlBlock(existing);
    const next = disconnect ? cleaned : `${cleaned}${cleaned ? '\n' : ''}${formatCodexTomlBlock(entry)}\n`;
    if (dryRun) {
      console.log(
        JSON.stringify(
          { ok: true, dryRun: true, action, host, targetPath: target.targetPath, block: disconnect ? null : formatCodexTomlBlock(entry) },
          null,
          2,
        ),
      );
      return;
    }
    fs.mkdirSync(path.dirname(target.targetPath), { recursive: true });
    fs.writeFileSync(target.targetPath, next, 'utf8');
    console.log(`[linengdive] ${disconnect ? 'Disconnected' : 'Connected'} ${host}: ${target.targetPath}`);
  }
}

function runStart(openBrowser) {
  const daemonPath = path.join(REPO_ROOT, 'brain', 'src', 'daemon.ts');
  const nodeArgs = ['--experimental-strip-types', daemonPath, ...(openBrowser ? ['--open'] : [])];
  const child = spawn(process.execPath, nodeArgs, { stdio: 'inherit', cwd: REPO_ROOT });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function printHelp() {
  console.log(`linengdive CLI v${VERSION} (macOS / Windows / Linux)
Usage:
  linengdive start [--open]
  linengdive doctor [--json]
  linengdive connect <antigravity|claude-code|codex|cursor> [--dry-run] [--config-dir <dir>]
  linengdive disconnect <antigravity|claude-code|codex|cursor> [--dry-run] [--config-dir <dir>]
`);
}

const args = process.argv.slice(2);
const cmd = args[0];
const asJson = args.includes('--json');
const dryRun = args.includes('--dry-run');
const openBrowser = args.includes('--open');
const cfgDirIdx = args.indexOf('--config-dir');
const configDir = cfgDirIdx !== -1 ? args[cfgDirIdx + 1] : undefined;

if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
  printHelp();
} else if (cmd === 'start') {
  runStart(openBrowser);
} else if (cmd === 'doctor') {
  runDoctor(asJson);
} else if (cmd === 'connect' || cmd === 'disconnect') {
  const host = args[1];
  if (!host || host.startsWith('--')) {
    console.error(`Missing host argument. Usage: linengdive ${cmd} <antigravity|claude-code|codex|cursor>`);
    process.exit(1);
  }
  runConnect(host, { dryRun, configDir, disconnect: cmd === 'disconnect' });
} else {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}
