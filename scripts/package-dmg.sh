#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="0.5.1"
ARCH="$(uname -m)"
DIST_DIR="${REPO_ROOT}/dist"
STAGE_DIR="$(mktemp -d)"
DMG_NAME="linengdive-${VERSION}-${ARCH}.dmg"
DMG_PATH="${DIST_DIR}/${DMG_NAME}"

cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

echo "[linengdive] 1/3 Building Release native binary..."
swift build --package-path "${REPO_ROOT}/native" -c release

echo "[linengdive] 2/3 Packaging self-contained linengdive.app..."
bash "${REPO_ROOT}/scripts/package-app.sh"

echo "[linengdive] 3/3 Creating macOS DMG installer: ${DMG_PATH}..."
mkdir -p "$DIST_DIR"
rm -f "$DMG_PATH"

cp -R "${REPO_ROOT}/linengdive.app" "${STAGE_DIR}/linengdive.app"
ln -s /Applications "${STAGE_DIR}/Applications"
cp "${REPO_ROOT}/HELP.md" "${STAGE_DIR}/使用帮助手册-HELP.md"

hdiutil create \
  -volname "linengdive ${VERSION}" \
  -srcfolder "$STAGE_DIR" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

(cd "$DIST_DIR" && shasum -a 256 "$DMG_NAME" > SHA256SUMS)

echo "[linengdive] Installer ready:"
ls -lh "$DMG_PATH" "${DIST_DIR}/SHA256SUMS"
cat "${DIST_DIR}/SHA256SUMS"
