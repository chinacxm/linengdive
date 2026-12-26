#!/usr/bin/env bash
set -euo pipefail

# linengdive one-line SHA-256 verified installer for macOS (Apple Silicon) & Linux (x86_64)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/chinacxm/linengdive/main/scripts/install.sh | bash
#   bash scripts/install.sh --dry-run [--version v0.7.0]

REPO="chinacxm/linengdive"
VERSION="${LINENGDIVE_VERSION:-latest}"
DRY_RUN=0
INSTALL_DIR=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --version)
      VERSION="${2:-latest}"
      shift 2
      ;;
    --install-dir)
      INSTALL_DIR="${2:-}"
      shift 2
      ;;
    -h|--help)
      echo "Usage: install.sh [--dry-run] [--version <vX.Y.Z|latest>] [--install-dir <path>]"
      exit 0
      ;;
    *)
      echo "[linengdive] Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Darwin)
    if [ "$ARCH" != "arm64" ]; then
      echo "[linengdive] macOS installer currently targets Apple Silicon (arm64); detected: $ARCH" >&2
      echo "[linengdive] You can still run from source on Intel Macs via Node.js 22+: git clone https://github.com/${REPO}.git" >&2
      exit 1
    fi
    PLATFORM="macos"
    ;;
  Linux)
    PLATFORM="linux"
    ;;
  *)
    echo "[linengdive] Unsupported OS for install.sh: $OS (use scripts/install.ps1 on Windows)" >&2
    exit 1
    ;;
esac

resolve_version() {
  if [ "$VERSION" != "latest" ]; then
    echo "${VERSION#v}"
    return
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "0.9.1"
    return
  fi
  local tag
  tag="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [ -z "$tag" ]; then
    echo "[linengdive] Failed to resolve latest GitHub release tag." >&2
    exit 1
  fi
  echo "${tag#v}"
}

VER_NUM="$(resolve_version)"
TAG="v${VER_NUM}"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

if [ "$PLATFORM" = "macos" ]; then
  ASSET="linengdive-${VER_NUM}-arm64.dmg"
  TARGET_DIR="${INSTALL_DIR:-/Applications}"
else
  ASSET="linengdive-${VER_NUM}-linux-x64.tar.gz"
  TARGET_DIR="${INSTALL_DIR:-${HOME}/.local/share/linengdive}"
fi

SUMS_URL="${BASE_URL}/SHA256SUMS"
ASSET_URL="${BASE_URL}/${ASSET}"

if [ "$DRY_RUN" -eq 1 ]; then
  cat <<EOF
{
  "ok": true,
  "dryRun": true,
  "platform": "${PLATFORM}",
  "arch": "${ARCH}",
  "version": "${VER_NUM}",
  "asset": "${ASSET}",
  "assetUrl": "${ASSET_URL}",
  "checksumUrl": "${SUMS_URL}",
  "targetDir": "${TARGET_DIR}"
}
EOF
  exit 0
fi

if [ "$PLATFORM" = "macos" ] && ! command -v node >/dev/null 2>&1; then
  echo "[linengdive] Warning: Node.js >= 22.6.0 is required on macOS for the Fast Brain runtime (https://nodejs.org/)." >&2
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "[linengdive] Downloading ${ASSET} (${TAG})..."
curl -fsSL "$ASSET_URL" -o "${TMP_DIR}/${ASSET}"
curl -fsSL "$SUMS_URL" -o "${TMP_DIR}/SHA256SUMS"

EXPECTED_HASH="$(awk -v f="$ASSET" '$2 == f { print $1 }' "${TMP_DIR}/SHA256SUMS" | head -n 1)"
if [ -z "$EXPECTED_HASH" ]; then
  echo "[linengdive] Security abort: ${ASSET} not found in SHA256SUMS." >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  ACTUAL_HASH="$(shasum -a 256 "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_HASH="$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
else
  echo "[linengdive] Neither shasum nor sha256sum found; cannot verify download." >&2
  exit 1
fi

if [ "$EXPECTED_HASH" != "$ACTUAL_HASH" ]; then
  echo "[linengdive] Security abort: SHA-256 mismatch!" >&2
  echo "  Expected: ${EXPECTED_HASH}" >&2
  echo "  Actual  : ${ACTUAL_HASH}" >&2
  exit 1
fi
echo "[linengdive] SHA-256 verified OK (${ACTUAL_HASH})."

if [ "$PLATFORM" = "macos" ]; then
  MOUNT_DIR="${TMP_DIR}/mnt"
  mkdir -p "$MOUNT_DIR"
  hdiutil attach "${TMP_DIR}/${ASSET}" -nobrowse -quiet -mountpoint "$MOUNT_DIR"
  rm -rf "${TARGET_DIR}/linengdive.app"
  cp -R "${MOUNT_DIR}/linengdive.app" "${TARGET_DIR}/linengdive.app"
  hdiutil detach "$MOUNT_DIR" -quiet || true
  xattr -dr com.apple.quarantine "${TARGET_DIR}/linengdive.app" 2>/dev/null || true
  echo "[linengdive] Installed to ${TARGET_DIR}/linengdive.app"
  echo "[linengdive] Launch with: open \"${TARGET_DIR}/linengdive.app\""
else
  mkdir -p "$TARGET_DIR" "${HOME}/.local/bin"
  tar -xzf "${TMP_DIR}/${ASSET}" -C "$TMP_DIR"
  SRC_EXTRACTED="${TMP_DIR}/linengdive-${VER_NUM}-linux-x64"
  rm -rf "$TARGET_DIR"
  mv "$SRC_EXTRACTED" "$TARGET_DIR"
  ln -sf "${TARGET_DIR}/linengdive.sh" "${HOME}/.local/bin/linengdive"
  echo "[linengdive] Installed to ${TARGET_DIR}"
  echo "[linengdive] Run optional desktop tools setup: \"${TARGET_DIR}/install-linux-deps.sh\""
  echo "[linengdive] Launch with: linengdive (or \"${TARGET_DIR}/linengdive.sh\")"
fi
