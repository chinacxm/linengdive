#!/usr/bin/env node
/**
 * Cross-platform packager for linengdive Windows x64 (.zip) & Linux x64 (.tar.gz).
 * Bundles:
 *   1. Precompiled ESM Fast Brain (`dist/brain/`) — zero `--experimental-strip-types` required.
 *   2. Verified portable Node.js 22 LTS runtime (`runtime/node.exe` / `runtime/node`),
 *      downloaded from nodejs.org and SHA-256 verified against official SHASUMS256.txt.
 *
 * Flags:
 *   node scripts/package-cross.mjs <windows|linux|all> [--no-runtime] [--node-version 22.14.0]
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version || '0.9.0';
const DIST_DIR = path.join(REPO_ROOT, 'dist');
const CACHE_DIR = path.join(REPO_ROOT, '.cache', 'node-runtime');

const argv = process.argv.slice(2);
const noRuntime = argv.includes('--no-runtime') || process.env.LINENGDIVE_NO_RUNTIME === '1';
const nodeVerIdx = argv.indexOf('--node-version');
const NODE_VERSION =
  (nodeVerIdx !== -1 && argv[nodeVerIdx + 1]) ||
  process.env.LINENGDIVE_NODE_VERSION ||
  '22.14.0';

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function ensureBuiltBrain() {
  const builtEntry = path.join(REPO_ROOT, 'dist', 'brain', 'daemon.js');
  if (!fs.existsSync(builtEntry)) {
    console.log('[linengdive] Compiling Fast Brain -> dist/brain/...');
    const tscJs = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    execFileSync(process.execPath, [tscJs, '-p', path.join(REPO_ROOT, 'tsconfig.build.json')], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  }
}

async function fetchToFile(url, destPath) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${resp.status} ${resp.statusText}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
}

async function downloadAndVerifyNodeArchive(platformKey) {
  const isWin = platformKey === 'windows';
  const archiveName = isWin
    ? `node-v${NODE_VERSION}-win-x64.zip`
    : `node-v${NODE_VERSION}-linux-x64.tar.gz`;
  const baseUrl = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const sumsUrl = `${baseUrl}/SHASUMS256.txt`;
  const archiveUrl = `${baseUrl}/${archiveName}`;

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const sumsPath = path.join(CACHE_DIR, `v${NODE_VERSION}-SHASUMS256.txt`);
  const archivePath = path.join(CACHE_DIR, archiveName);

  if (!fs.existsSync(sumsPath)) {
    console.log(`[linengdive] Downloading Node.js v${NODE_VERSION} SHASUMS256.txt...`);
    await fetchToFile(sumsUrl, sumsPath);
  }
  const sumsText = fs.readFileSync(sumsPath, 'utf8');
  const expectedLine = sumsText
    .split(/\r?\n/)
    .find((line) => line.trim().endsWith(`  ${archiveName}`));
  if (!expectedLine) {
    throw new Error(`Security abort: ${archiveName} not found in Node.js SHASUMS256.txt`);
  }
  const expectedHash = expectedLine.trim().split(/\s+/)[0].toLowerCase();

  let needsDownload = !fs.existsSync(archivePath);
  if (!needsDownload) {
    const existingHash = sha256File(archivePath).toLowerCase();
    if (existingHash !== expectedHash) {
      console.warn(`[linengdive] Cached ${archiveName} checksum mismatch; re-downloading...`);
      needsDownload = true;
    }
  }
  if (needsDownload) {
    console.log(`[linengdive] Downloading portable Node.js runtime: ${archiveName}...`);
    await fetchToFile(archiveUrl, archivePath);
  }

  const actualHash = sha256File(archivePath).toLowerCase();
  if (actualHash !== expectedHash) {
    fs.rmSync(archivePath, { force: true });
    throw new Error(
      `Security abort: SHA-256 mismatch for ${archiveName}! Expected=${expectedHash} Actual=${actualHash}`,
    );
  }
  console.log(`[linengdive] Verified Node.js runtime ${archiveName} (SHA-256 OK)`);
  return archivePath;
}

async function bundleNodeRuntime(platformKey, stageRoot) {
  if (noRuntime) {
    console.log(`[linengdive] Skipping portable Node.js runtime for ${platformKey} (--no-runtime).`);
    return;
  }
  const archivePath = await downloadAndVerifyNodeArchive(platformKey);
  const runtimeDir = path.join(stageRoot, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });

  const extractTmp = fs.mkdtempSync(path.join(os.tmpdir(), `linengdive-node-${platformKey}-`));
  try {
    if (platformKey === 'windows') {
      const folderName = `node-v${NODE_VERSION}-win-x64`;
      if (process.platform === 'win32') {
        // Use Windows built-in bsdtar (avoids PowerShell 7 Expand-Archive ExtractToDirectory overload bug)
        execFileSync(
          'tar',
          ['-xf', archivePath, '-C', extractTmp, `${folderName}/node.exe`, `${folderName}/LICENSE`],
          { stdio: 'inherit' },
        );
      } else {
        execFileSync('unzip', ['-q', archivePath, `${folderName}/node.exe`, `${folderName}/LICENSE`, '-d', extractTmp], {
          stdio: 'inherit',
        });
      }
      fs.copyFileSync(path.join(extractTmp, folderName, 'node.exe'), path.join(runtimeDir, 'node.exe'));
      const lic = path.join(extractTmp, folderName, 'LICENSE');
      if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(runtimeDir, 'LICENSE.node'));
      console.log(`[linengdive] Embedded portable runtime/node.exe (Node v${NODE_VERSION})`);
    } else {
      const folderName = `node-v${NODE_VERSION}-linux-x64`;
      execFileSync(
        'tar',
        ['-xzf', archivePath, '-C', extractTmp, `${folderName}/bin/node`, `${folderName}/LICENSE`],
        { stdio: 'inherit' },
      );
      const destNode = path.join(runtimeDir, 'node');
      fs.copyFileSync(path.join(extractTmp, folderName, 'bin', 'node'), destNode);
      fs.chmodSync(destNode, 0o755);
      const lic = path.join(extractTmp, folderName, 'LICENSE');
      if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(runtimeDir, 'LICENSE.node'));
      console.log(`[linengdive] Embedded portable runtime/node (Node v${NODE_VERSION})`);
    }
  } finally {
    fs.rmSync(extractTmp, { recursive: true, force: true });
  }
}

function copyCommonPayload(stageRoot) {
  ensureBuiltBrain();
  fs.mkdirSync(stageRoot, { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'dist', 'brain'), path.join(stageRoot, 'dist', 'brain'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'brain', 'src'), path.join(stageRoot, 'brain', 'src'), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'plugin'), path.join(stageRoot, 'plugin'), { recursive: true });
  fs.mkdirSync(path.join(stageRoot, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'cli.mjs'), path.join(stageRoot, 'scripts', 'cli.mjs'));
  for (const doc of ['package.json', 'README.md', 'README.zh-CN.md', 'HELP.md', 'BENCHMARKS.md', 'LICENSE']) {
    const src = path.join(REPO_ROOT, doc);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(stageRoot, doc));
  }
}

function writeWindowsLaunchers(stageRoot) {
  const bat = `@echo off
setlocal
set "NODE_BIN=%~dp0runtime\\node.exe"
if not exist "%NODE_BIN%" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo [linengdive] Bundled runtime not found and Node.js 22+ is not installed. Download from https://nodejs.org/
    pause
    exit /b 1
  )
  set "NODE_BIN=node"
)
echo [linengdive] Starting Windows Desktop Agent + Admin Console (http://127.0.0.1:38420) ...
if exist "%~dp0dist\\brain\\daemon.js" (
  "%NODE_BIN%" "%~dp0dist\\brain\\daemon.js" --open
) else (
  "%NODE_BIN%" --experimental-strip-types "%~dp0brain\\src\\daemon.ts" --open
)
`;
  fs.writeFileSync(path.join(stageRoot, 'linengdive.bat'), bat.replace(/\r?\n/g, '\r\n'), 'utf8');

  const ps1 = `param(
  [switch]$Doctor,
  [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'
$EmbeddedNode = Join-Path $PSScriptRoot "runtime\\node.exe"
if (Test-Path $EmbeddedNode) {
  $NodeBin = $EmbeddedNode
} elseif (Get-Command node -ErrorAction SilentlyContinue) {
  $NodeBin = "node"
} else {
  Write-Error "Bundled runtime not found and Node.js 22+ is not installed. Install from https://nodejs.org/"
  exit 1
}
if ($Doctor) {
  & $NodeBin "$PSScriptRoot\\scripts\\cli.mjs" doctor
  exit $LASTEXITCODE
}
$BuiltEntry = Join-Path $PSScriptRoot "dist\\brain\\daemon.js"
if (Test-Path $BuiltEntry) {
  $argsList = @($BuiltEntry)
} else {
  $argsList = @("--experimental-strip-types", "$PSScriptRoot\\brain\\src\\daemon.ts")
}
if (-not $NoOpen) { $argsList += "--open" }
& $NodeBin @argsList
`;
  fs.writeFileSync(path.join(stageRoot, 'start-linengdive.ps1'), ps1.replace(/\r?\n/g, '\r\n'), 'utf8');
}

function writeLinuxLaunchers(stageRoot) {
  const sh = `#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
if [ -x "$DIR/runtime/node" ]; then
  NODE_BIN="$DIR/runtime/node"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  echo "[linengdive] Bundled runtime not found and Node.js 22+ is not installed. Install from https://nodejs.org/" >&2
  exit 1
fi
if [ -f "$DIR/dist/brain/daemon.js" ]; then
  exec "$NODE_BIN" "$DIR/dist/brain/daemon.js" --open "$@"
else
  exec "$NODE_BIN" --experimental-strip-types "$DIR/brain/src/daemon.ts" --open "$@"
fi
`;
  const shPath = path.join(stageRoot, 'linengdive.sh');
  fs.writeFileSync(shPath, sh, { encoding: 'utf8', mode: 0o755 });

  const depsSh = `#!/usr/bin/env bash
set -euo pipefail
echo "[linengdive] Installing recommended Linux desktop automation & security tools..."
if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update
  sudo apt-get install -y xdotool x11-utils scrot zenity libnotify-bin libsecret-tools python3-pyatspi || true
elif command -v dnf >/dev/null 2>&1; then
  sudo dnf install -y xdotool xprop scrot zenity libnotify libsecret python3-pyatspi || true
elif command -v pacman >/dev/null 2>&1; then
  sudo pacman -Sy --noconfirm xdotool xorg-xprop scrot zenity libnotify libsecret || true
else
  echo "Please install: xdotool (or ydotool on Wayland), scrot (or grim), zenity, libnotify, libsecret."
fi
echo "[linengdive] Done. Run './linengdive.sh' or 'node scripts/cli.mjs doctor' to verify."
`;
  const depsPath = path.join(stageRoot, 'install-linux-deps.sh');
  fs.writeFileSync(depsPath, depsSh, { encoding: 'utf8', mode: 0o755 });

  const desktop = `[Desktop Entry]
Type=Application
Name=linengdive
Comment=Dual-brain desktop control & screen coaching agent (Claude / Gemini / Codex / AGY)
Exec=bash -c 'cd "$(dirname "%k")" && ./linengdive.sh'
Terminal=false
Categories=Utility;Development;
`;
  fs.writeFileSync(path.join(stageRoot, 'linengdive.desktop'), desktop, 'utf8');
}

async function buildWindowsZip() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-win-'));
  const bundleName = `linengdive-${VERSION}-win-x64`;
  const stageRoot = path.join(tmpDir, bundleName);
  const outZip = path.join(DIST_DIR, `${bundleName}.zip`);
  try {
    copyCommonPayload(stageRoot);
    await bundleNodeRuntime('windows', stageRoot);
    writeWindowsLaunchers(stageRoot);
    fs.mkdirSync(DIST_DIR, { recursive: true });
    fs.rmSync(outZip, { force: true });
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `Compress-Archive -Path "${stageRoot}" -DestinationPath "${outZip}" -Force`],
        { stdio: 'inherit' },
      );
    } else {
      execFileSync('zip', ['-rq', outZip, bundleName], { cwd: tmpDir, stdio: 'inherit' });
    }
    const sizeMb = (fs.statSync(outZip).size / (1024 * 1024)).toFixed(1);
    console.log(`[linengdive] Packaged Windows bundle: ${outZip} (${sizeMb} MB)`);
    return outZip;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function buildLinuxTarball() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-linux-'));
  const bundleName = `linengdive-${VERSION}-linux-x64`;
  const stageRoot = path.join(tmpDir, bundleName);
  const outTar = path.join(DIST_DIR, `${bundleName}.tar.gz`);
  try {
    copyCommonPayload(stageRoot);
    await bundleNodeRuntime('linux', stageRoot);
    writeLinuxLaunchers(stageRoot);
    fs.mkdirSync(DIST_DIR, { recursive: true });
    fs.rmSync(outTar, { force: true });
    execFileSync('tar', ['-czf', outTar, '-C', tmpDir, bundleName], { stdio: 'inherit' });
    const sizeMb = (fs.statSync(outTar).size / (1024 * 1024)).toFixed(1);
    console.log(`[linengdive] Packaged Linux tarball: ${outTar} (${sizeMb} MB)`);
    return outTar;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function refreshChecksums() {
  if (!fs.existsSync(DIST_DIR)) return;
  const artifacts = fs
    .readdirSync(DIST_DIR)
    .filter((f) => f.startsWith(`linengdive-${VERSION}-`) && /\.(dmg|zip|tar\.gz)$/.test(f))
    .sort();
  if (artifacts.length === 0) return;
  const lines = artifacts.map((name) => `${sha256File(path.join(DIST_DIR, name))}  ${name}`);
  const outPath = path.join(DIST_DIR, 'SHA256SUMS');
  fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
  console.log('[linengdive] Updated SHA256SUMS:\n' + lines.join('\n'));
}

async function main() {
  const target = argv.find((a) => !a.startsWith('-')) || 'all';
  if (target === 'windows') {
    await buildWindowsZip();
  } else if (target === 'linux') {
    await buildLinuxTarball();
  } else if (target === 'all') {
    await buildWindowsZip();
    await buildLinuxTarball();
  } else {
    console.error(`Usage: node scripts/package-cross.mjs <windows|linux|all> [--no-runtime] [--node-version X.Y.Z]`);
    process.exit(1);
  }
  refreshChecksums();
}

main().catch((err) => {
  console.error('[linengdive] Packaging failed:', err);
  process.exit(1);
});
