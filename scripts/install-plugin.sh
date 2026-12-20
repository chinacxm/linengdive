#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/linengdive"

echo "[linengdive] Installing plugin to ${TARGET_DIR} ..."
mkdir -p "${TARGET_DIR}/bin"

# Copy plugin bundle (manifest, mcp_config, hooks, rules, skills, sidecars, scripts, mcp-server, mcp-app)
cp -R "${REPO_ROOT}/plugin/." "${TARGET_DIR}/"
chmod +x "${TARGET_DIR}/scripts/run-daemon.sh"

# Copy shared brain source so MCP server resolves ../../../brain/src/index.ts cleanly
mkdir -p "${TARGET_DIR}/brain"
cp -R "${REPO_ROOT}/brain/src" "${TARGET_DIR}/brain/src"

# Update relative import path in installed server copy if needed
node -e "
const fs = require('fs');
const p = '${TARGET_DIR}/mcp-server/src/server.ts';
const s = fs.readFileSync(p, 'utf8').replace('../../../brain/src/index.ts', '../../brain/src/index.ts');
fs.writeFileSync(p, s, 'utf8');
"

# Copy native binary if already built
if [ -x "${REPO_ROOT}/native/.build/release/LinengDiveApp" ]; then
  cp "${REPO_ROOT}/native/.build/release/LinengDiveApp" "${TARGET_DIR}/bin/LinengDiveApp"
elif [ -x "${REPO_ROOT}/native/.build/debug/LinengDiveApp" ]; then
  cp "${REPO_ROOT}/native/.build/debug/LinengDiveApp" "${TARGET_DIR}/bin/LinengDiveApp"
fi

echo "[linengdive] Installed! Manage it in Antigravity Customizations/Plugins."
