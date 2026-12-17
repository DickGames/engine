#!/bin/bash
# Assemble the portable comparison and optional macOS applications in a new folder.
set -euo pipefail
out="${1:?Pass an unused absolute output directory}"
[[ "$out" == /* ]] || exit 2
mkdir "$out"
cd "$(dirname "$0")/dist"
cp index.html summary.json sizes.json measurements.json frames.json interaction.json replay.json "$out/"
for v in js rust phaser phaser43; do
  mkdir "$out/$v"
  cp "$v/index.html" "$out/$v/"
done
if [[ -f mac.json ]]; then
  mkdir "$out/macOS"
  cp mac.json "$out/"
  for v in js rust phaser phaser43; do
    cmp "$v/index.html" "Tide-$v.app/Contents/Resources/index.html"
    ditto "Tide-$v.app" "$out/macOS/Tide-$v.app"
    codesign --verify --deep --strict "$out/macOS/Tide-$v.app"
  done
fi
