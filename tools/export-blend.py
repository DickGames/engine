"""Invoked through Blender's background CLI after opening the selected project."""
import bpy
import json
import pathlib
import sys

target, receipt = sys.argv[sys.argv.index("--") + 1:]
deps = set()
for filepath in bpy.utils.blend_paths(absolute=True, packed=False):
    p = pathlib.Path(filepath)
    if p.is_file():
        deps.add(str(p.resolve()))
bpy.ops.export_scene.gltf(filepath=target, export_format="GLB")
pathlib.Path(receipt).write_text(json.dumps(sorted(deps)))
