#!/bin/sh
set -eu
mkdir "$3"
mkdir "$3/dist"
cp ../godot/project.godot ../godot/main.tscn grid.gd "$3/"
cp ../../../examples/switchpost/assets/surveyor.glb "$3/actor.bin"
sed 's/include_filter=""/include_filter="actor.bin"/' ../godot/export_presets.cfg > "$3/export_presets.cfg"
printf 'custom_template/release="%s"\n' "$2" >> "$3/export_presets.cfg"
"$1" --headless --path "$3" --export-release Web "$3/dist/index.html"
