#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version || '0.5.0';
const DIST_DIR = path.join(REPO_ROOT, 'dist');

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyCommonPayload(stageRoot) {
  fs.mkdirSync(stageRoot, { recursive: true });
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
where node >nul 2>nul
if errorlevel 1 (
  echo [linengdive] Node.js 22+ is required. Download from https://nodejs.org/
  pause
  exit /b 1
)
echo [linengdive] Starting Windows Desktop Agent + Admin Console (http://127.0.0.1:38420) ...
node --experimental-strip-types "%~dp0brain\\src\\daemon.ts" --open
`;
  fs.writeFileSync(path.join(stageRoot, 'linengdive.bat'), bat.replace(/\r?\n/g, '\r\n'), 'utf8');

  const ps1 = `param(
  [switch]$Doctor,
  [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 22+ is required. Install from https://nodejs.org/"
  exit 1
}
if ($Doctor) {
  node "$PSScriptRoot\\scripts\\cli.mjs" doctor
  exit $LASTEXITCODE
}
$argsList = @("--experimental-strip-types", "$PSScriptRoot\\brain\\src\\daemon.ts")
if (-not $NoOpen) { $argsList += "--open" }
node @argsList
`;
  fs.writeFileSync(path.join(stageRoot, 'start-linengdive.ps1'), ps1.replace(/\r?\n/g, '\r\n'), 'utf8');
}

function writeLinuxLaunchers(stageRoot) {
  const sh = `#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "[linengdive] Node.js 22+ is required. Install from https://nodejs.org/" >&2
  exit 1
fi
exec node --experimental-strip-types "$DIR/brain/src/daemon.ts" --open "$@"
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
echo "[linengdive] Done. Run 'node scripts/cli.mjs doctor' to verify."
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

function buildWindowsZip() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-win-'));
  const bundleName = `linengdive-${VERSION}-win-x64`;
  const stageRoot = path.join(tmpDir, bundleName);
  const outZip = path.join(DIST_DIR, `${bundleName}.zip`);
  try {
    copyCommonPayload(stageRoot);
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
    console.log(`[linengdive] Packaged Windows bundle: ${outZip}`);
    return outZip;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function buildLinuxTarball() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-linux-'));
  const bundleName = `linengdive-${VERSION}-linux-x64`;
  const stageRoot = path.join(tmpDir, bundleName);
  const outTar = path.join(DIST_DIR, `${bundleName}.tar.gz`);
  try {
    copyCommonPayload(stageRoot);
    writeLinuxLaunchers(stageRoot);
    fs.mkdirSync(DIST_DIR, { recursive: true });
    fs.rmSync(outTar, { force: true });
    execFileSync('tar', ['-czf', outTar, '-C', tmpDir, bundleName], { stdio: 'inherit' });
    console.log(`[linengdive] Packaged Linux tarball: ${outTar}`);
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

const target = process.argv[2] || 'all';
if (target === 'windows') {
  buildWindowsZip();
} else if (target === 'linux') {
  buildLinuxTarball();
} else if (target === 'all') {
  buildWindowsZip();
  buildLinuxTarball();
} else {
  console.error(`Usage: node scripts/package-cross.mjs <windows|linux|all>`);
  process.exit(1);
}
refreshChecksums();
