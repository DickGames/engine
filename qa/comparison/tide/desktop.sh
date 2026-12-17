#!/usr/bin/env bash
# Package an offline macOS WKWebView host for a Tide variant.
# Usage (from this folder): bash desktop.sh js|rust|phaser|phaser43
set -euo pipefail

VARIANT="${1:-}"
case "$VARIANT" in
  js|rust|phaser|phaser43) ;;
  *)
    echo "usage: bash desktop.sh js|rust|phaser|phaser43" >&2
    exit 1
    ;;
esac

ROOT="$(cd "$(dirname "$0")" && pwd)"
DIST="$ROOT/dist"
HTML="$DIST/$VARIANT/index.html"
APP_NAME="Tide-$VARIANT"
APP="$DIST/$APP_NAME.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
HOST_SRC="$ROOT/host.swift"

if [[ ! -f "$HTML" ]]; then
  echo "missing $HTML (self-contained index.html required)" >&2
  exit 1
fi
if [[ ! -f "$HOST_SRC" ]]; then
  echo "missing $HOST_SRC" >&2
  exit 1
fi

rm -rf "$APP"
mkdir -p "$MACOS" "$RESOURCES"
cp "$HTML" "$RESOURCES/index.html"

swiftc -O \
  -o "$MACOS/$APP_NAME" \
  "$HOST_SRC" \
  -framework Cocoa \
  -framework WebKit

cat > "$CONTENTS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>$APP_NAME</string>
  <key>CFBundleIdentifier</key>
  <string>local.tide.$VARIANT</string>
  <key>CFBundleName</key>
  <string>$APP_NAME</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
EOF

codesign --force --deep --sign - "$APP"
echo "built $APP"
