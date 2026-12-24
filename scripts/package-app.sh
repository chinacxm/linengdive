#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_BUNDLE="${REPO_ROOT}/linengdive.app"
OLD_BUNDLE="${REPO_ROOT}/linengdive.app"

BIN_SRC="${REPO_ROOT}/native/.build/release/LinengDiveApp"
if [ ! -x "$BIN_SRC" ]; then
  BIN_SRC="${REPO_ROOT}/native/.build/debug/LinengDiveApp"
fi

if [ ! -x "$BIN_SRC" ]; then
  echo "[linengdive] Building native app first..."
  swift build --package-path "${REPO_ROOT}/native"
  BIN_SRC="${REPO_ROOT}/native/.build/debug/LinengDiveApp"
fi

rm -rf "$APP_BUNDLE" "$OLD_BUNDLE"
mkdir -p "${APP_BUNDLE}/Contents/MacOS" "${APP_BUNDLE}/Contents/Resources/brain"
cp "$BIN_SRC" "${APP_BUNDLE}/Contents/MacOS/linengdive"
chmod +x "${APP_BUNDLE}/Contents/MacOS/linengdive"
cp -R "${REPO_ROOT}/brain/src" "${APP_BUNDLE}/Contents/Resources/brain/src"

# Generate native macOS AppIcon.icns
ICONSET_DIR="$(mktemp -d)/AppIcon.iconset"
swift "${REPO_ROOT}/scripts/make-icon.swift" "$ICONSET_DIR"
iconutil -c icns "$ICONSET_DIR" -o "${APP_BUNDLE}/Contents/Resources/AppIcon.icns"
rm -rf "$(dirname "$ICONSET_DIR")"

cat > "${APP_BUNDLE}/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>linengdive</string>
  <key>CFBundleIdentifier</key>
  <string>com.linengdive.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>linengdive</string>
  <key>CFBundleDisplayName</key>
  <string>linengdive</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.9.0</string>
  <key>CFBundleVersion</key>
  <string>12</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>linengdive 需要访问麦克风以启用实时语音与本地离线听写控制。</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>linengdive 使用 macOS 本地离线语音识别将您的语音指令转为桌面动作（无需云端 API Key）。</string>
  <key>NSScreenCaptureUsageDescription</key>
  <string>linengdive 需要屏幕录制权限以按需识别屏幕界面元素（支持隐私窗口过滤）。</string>
</dict>
</plist>
EOF

codesign --force --deep --sign - "$APP_BUNDLE"
echo "[linengdive] Packaged: ${APP_BUNDLE}"
