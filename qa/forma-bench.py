"""Optional comparison. Run with Python containing bpy and Forma on PATH."""

import json, os, platform, statistics, struct, subprocess, sys, tempfile, time
from pathlib import Path

here = Path(__file__).resolve()
cli = here.parents[1] / "tools/cli.mjs"
recipe = here.parent / "fixtures/frame.forma"


def blender(out):
    import bpy

    bpy.ops.wm.read_factory_settings(use_empty=True)

    def box(size):
        bpy.ops.mesh.primitive_cube_add()
        obj = bpy.context.object
        obj.dimensions = size
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        return obj

    frame = box((1.2, 0.1, 1.6))
    frame.name = "frame"
    hole = box((1, 0.2, 1.4))
    mod = frame.modifiers.new("opening", "BOOLEAN")
    mod.operation, mod.object = "DIFFERENCE", hole
    bpy.context.view_layer.objects.active = frame
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(hole, do_unlink=True)
    oak = bpy.data.materials.new("oak")
    if not oak.use_nodes:
        oak.use_nodes = True
    shader = oak.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (0.17064494, 0.03968192, 0.00719441, 1)
    shader.inputs["Roughness"].default_value = 0.65
    frame.data.materials.clear()
    for face in frame.data.polygons:
        face.material_index = 0
    frame.data.materials.append(oak)
    bpy.ops.export_scene.gltf(filepath=out, export_format="GLB")


def measure(root, name):
    target = root / (name + ".glb")
    cmd = (
        [sys.executable, str(here), "--generate", str(target)]
        if name == "bpy"
        else [
            os.environ.get("FORMA", "forma"),
            "eval",
            "--strict",
            "--no-fs",
            "--scene",
            "--out",
            str(target),
            str(recipe),
        ]
    )
    start = time.perf_counter()
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL)
    generated = time.perf_counter()
    data = json.loads(
        subprocess.check_output(
            ["node", str(cli), "import", str(root), str(target), name]
        )
    )
    end = time.perf_counter()
    verify(root / data["asset"])
    if name == "forma":
        begin = time.perf_counter()
        direct = json.loads(
            subprocess.check_output(
                ["node", str(cli), "import", str(root), str(recipe), "direct"]
            )
        )
        direct_ms = round((time.perf_counter() - begin) * 1000, 2)
        assert direct["sha256"] == data["sha256"]
    return dict(
        export_ms=round((generated - start) * 1000, 2),
        total_ms=round((end - start) * 1000, 2),
        **({"direct_ms": direct_ms} if name == "forma" else {}),
        triangles=data["metrics"]["after"]["triangles"],
        bytes=data["bytes"]
    )


def verify(path):
    raw = path.read_bytes()
    doc = json.loads(raw[20 : 20 + struct.unpack_from("<I", raw, 12)[0]])
    prim = doc["meshes"][0]["primitives"][0]
    pos = doc["accessors"][prim["attributes"]["POSITION"]]
    assert all(
        abs((hi - lo) - expected) < 1e-5
        for hi, lo, expected in zip(pos["max"], pos["min"], (1.2, 1.6, 0.1))
    )
    mat = doc["materials"][prim["material"]]["pbrMetallicRoughness"]
    assert abs(mat["roughnessFactor"] - 0.65) < 1e-5


if __name__ == "__main__":
    if sys.argv[1:2] == ["--generate"]:
        blender(sys.argv[2])
    else:
        with tempfile.TemporaryDirectory() as tmp:
            runs = {"forma": [], "bpy": []}
            for i in range(
                10
            ):  # warm both paths once, alternate order, fresh processes
                for key in list(runs)[:: 1 if i % 2 else -1]:
                    root = Path(tmp) / str(i) / key
                    root.mkdir(parents=True)
                    sample = measure(root, key)
                    if i:
                        runs[key].append(sample)
            medians = {
                k: {
                    m: statistics.median(r[m] for r in rows)
                    for m in ("export_ms", "total_ms")
                }
                for k, rows in runs.items()
            }
            medians["forma"]["direct_ms"] = statistics.median(
                r["direct_ms"] for r in runs["forma"]
            )
            import importlib.metadata

            print(
                json.dumps(
                    dict(
                        machine=platform.machine(),
                        system=platform.platform(),
                        python=platform.python_version(),
                        bpy=importlib.metadata.version("bpy"),
                        node=subprocess.check_output(["node", "-v"], text=True).strip(),
                        forma=subprocess.check_output(
                            [os.environ.get("FORMA", "forma"), "--version"], text=True
                        ).strip(),
                        medians=medians,
                        runs=runs,
                    ),
                    indent=2,
                )
            )
