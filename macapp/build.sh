#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/dist/Aurora.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"

cp "$ROOT/macapp/Info.plist" "$APP/Contents/Info.plist"
if [ -f "$ROOT/macapp/Aurora.icns" ]; then
  cp "$ROOT/macapp/Aurora.icns" "$APP/Contents/Resources/Aurora.icns"
fi

cp "$ROOT/index.html" "$APP/Contents/Resources/web/"
cp -R "$ROOT/css" "$ROOT/js" "$APP/Contents/Resources/web/"
if [ -d "$ROOT/assets" ]; then
  cp -R "$ROOT/assets" "$APP/Contents/Resources/web/"
fi

xcrun swiftc -O -framework Cocoa -framework WebKit \
  -o "$APP/Contents/MacOS/Aurora" "$ROOT"/macapp/*.swift

codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

echo "built: $APP"
