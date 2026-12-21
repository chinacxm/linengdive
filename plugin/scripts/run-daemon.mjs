#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(__dirname, '..');

const nativeCandidates = [
  path.join(PLUGIN_DIR, 'bin', 'LinengDiveApp'),
  path.resolve(PLUGIN_DIR, '..', 'native', '.build', 'release', 'LinengDiveApp'),
  path.resolve(PLUGIN_DIR, '..', 'native', '.build', 'debug', 'LinengDiveApp'),
];

const daemonCandidates = [
  path.join(PLUGIN_DIR, 'brain', 'src', 'daemon.ts'),
  path.resolve(PLUGIN_DIR, '..', 'brain', 'src', 'daemon.ts'),
];

let nativeChild = null;
let daemonChild = null;

function cleanup() {
  if (daemonChild && !daemonChild.killed) {
    daemonChild.kill('SIGTERM');
  }
  if (nativeChild && !nativeChild.killed) {
    nativeChild.kill('SIGTERM');
  }
}

process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('exit', cleanup);

// On macOS, launch the optional Swift 6 companion binary if built
if (process.platform === 'darwin') {
  const binPath = nativeCandidates.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (binPath) {
    nativeChild = spawn(binPath, [], { stdio: 'inherit' });
    nativeChild.on('error', (err) => {
      console.error(`[linengdive] macOS native companion failed:`, err.message);
    });
  }
}

const daemonScript = daemonCandidates.find((p) => fs.existsSync(p));
if (!daemonScript) {
  console.error('[linengdive] daemon.ts not found; sidecar exiting cleanly.');
  process.exit(0);
}

daemonChild = spawn(process.execPath, ['--experimental-strip-types', daemonScript], {
  stdio: 'inherit',
});

daemonChild.on('exit', (code) => {
  cleanup();
  process.exit(code ?? 0);
});
