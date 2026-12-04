#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/dist/Aurora.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"

VERSION="${AURORA_VERSION:-$(node "$ROOT/tools/changelog.mjs" version)}"
BUILD_VERSION="${VERSION#v}"
BUILD_VERSION="${BUILD_VERSION%%[-+]*}"
if ! printf '%s\n' "$BUILD_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Invalid Aurora version: $VERSION" >&2
  exit 1
fi
cp "$ROOT/macapp/Info.plist" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_VERSION" "$APP/Contents/Info.plist"
if [ -f "$ROOT/macapp/Aurora.icns" ]; then
  cp "$ROOT/macapp/Aurora.icns" "$APP/Contents/Resources/Aurora.icns"
fi

cp "$ROOT/index.html" "$APP/Contents/Resources/web/"
cp -R "$ROOT/css" "$ROOT/js" "$APP/Contents/Resources/web/"
# 先编译 C++/WASM 内核（无工具链时脚本自行跳过，运行时回退 JS）
if [ -x "$ROOT/kernel/build-wasm.sh" ]; then
  "$ROOT/kernel/build-wasm.sh" || true
fi
if [ -d "$ROOT/assets" ]; then
  cp -R "$ROOT/assets" "$APP/Contents/Resources/web/"
fi

# 原生 QuickJS（M3 页面脚本宿主）；版本宏用于 QuickJS 内存统计字符串
QUICKJS_DIR="$ROOT/third_party/quickjs"
QJS_BUILD="$ROOT/.build/quickjs"
mkdir -p "$QJS_BUILD"
for source in quickjs cutils libregexp libunicode libbf; do
  xcrun clang -O2 -fno-strict-aliasing -DCONFIG_BIGNUM -DCONFIG_VERSION='"2024-01-13"' \
    -I"$QUICKJS_DIR" -c "$QUICKJS_DIR/$source.c" -o "$QJS_BUILD/$source.o"
done
xcrun clang -O2 -fno-strict-aliasing -DCONFIG_VERSION='"2024-01-13"' -I"$ROOT/macapp" -I"$QUICKJS_DIR" \
  -c "$ROOT/macapp/quickjs_bridge.c" -o "$QJS_BUILD/bridge.o"
xcrun libtool -static -o "$QJS_BUILD/libquickjs.a" "$QJS_BUILD"/*.o

xcrun swiftc -O -framework Cocoa -framework WebKit -framework Metal -framework QuartzCore \
  -framework CoreText -framework ImageIO -framework AVFoundation -framework AVKit -framework UniformTypeIdentifiers \
  -import-objc-header "$ROOT/macapp/AuroraQuickJS.h" \
  -o "$APP/Contents/MacOS/Aurora" "$ROOT"/macapp/*.swift "$QJS_BUILD/libquickjs.a"

codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

echo "built: $APP"
