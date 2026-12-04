#!/bin/bash
# iOS 版构建：默认出未签名 ipa，传 simulator 则出模拟器包用于验证
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-device}"

if [ "$MODE" = "simulator" ]; then
  SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
  TARGET="x86_64-apple-ios14.0-simulator"
  OUT="$ROOT/dist/ios-sim"
  OPT="-Onone"
else
  SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
  TARGET="arm64-apple-ios14.0"
  OUT="$ROOT/dist/ios"
  OPT="-O"
fi

APP="$OUT/Aurora.app"
rm -rf "$OUT"
mkdir -p "$APP/web"

xcrun swiftc $OPT -target "$TARGET" -sdk "$SDK" \
  -framework UIKit -framework WebKit \
  -o "$APP/Aurora" "$ROOT"/iosapp/*.swift

VERSION="${AURORA_VERSION:-$(node "$ROOT/tools/changelog.mjs" version)}"
BUILD_VERSION="${VERSION#v}"
BUILD_VERSION="${BUILD_VERSION%%[-+]*}"
if ! printf '%s\n' "$BUILD_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Invalid Aurora version: $VERSION" >&2
  exit 1
fi
cp "$ROOT/iosapp/Info.plist" "$APP/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$APP/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_VERSION" "$APP/Info.plist"
cp "$ROOT/index.html" "$APP/web/"
cp -R "$ROOT/css" "$ROOT/js" "$APP/web/"
# 先编译 C++/WASM 内核（无工具链时脚本自行跳过，运行时回退 JS）
if [ -x "$ROOT/kernel/build-wasm.sh" ]; then
  "$ROOT/kernel/build-wasm.sh" || true
fi
if [ -d "$ROOT/assets" ]; then
  cp -R "$ROOT/assets" "$APP/web/"
fi

# 传统 CFBundleIconFiles 图标（模拟器与侧载都认）
ICON_SRC="$ROOT/assets/aurora-logo.png"
if [ -f "$ICON_SRC" ]; then
  sips -z 120 120 "$ICON_SRC" --out "$APP/Icon-60@2x.png" >/dev/null
  sips -z 180 180 "$ICON_SRC" --out "$APP/Icon-60@3x.png" >/dev/null
  sips -z 76 76 "$ICON_SRC" --out "$APP/Icon-76.png" >/dev/null
  sips -z 152 152 "$ICON_SRC" --out "$APP/Icon-76@2x.png" >/dev/null
fi

if [ "$MODE" = "simulator" ]; then
  echo "built simulator app: $APP"
  exit 0
fi

# 真机：临时签名，产出未签名 ipa（侧载工具会重签）
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/Payload"
cp -R "$APP" "$STAGE/Payload/"
rm -f "$ROOT/dist/Aurora-iOS-unsigned.ipa"
ditto -c -k --norsrc --keepParent "$STAGE/Payload" "$ROOT/dist/Aurora-iOS-unsigned.ipa"
rm -rf "$STAGE"
echo "built ipa: $ROOT/dist/Aurora-iOS-unsigned.ipa"
