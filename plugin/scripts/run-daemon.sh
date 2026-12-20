#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BIN_PATH="$PLUGIN_DIR/bin/GravityDiveApp"
DAEMON_SCRIPT="$PLUGIN_DIR/brain/src/daemon.ts"

if [ ! -x "$BIN_PATH" ]; then
  echo "[gravity-dive] Native binary not found at $BIN_PATH. Build with: npm run build:native" >&2
  exit 1
fi

"$BIN_PATH" &
NATIVE_PID=$!
cleanup() {
  kill "$NATIVE_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if [ -f "$DAEMON_SCRIPT" ]; then
  node --experimental-strip-types "$DAEMON_SCRIPT"
else
  wait "$NATIVE_PID"
fi
