"""QA: asset_import triangle glTF + asset_links, stale/bad reimport preserves output."""

from __future__ import annotations

import base64
import hashlib
import json
import struct


def _triangle_gltf() -> bytes:
    # 3 float POSITION + 3 u16 indices (self-contained data URI, no external deps).
    blob = struct.pack("<9f", 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0)
    blob += struct.pack("<3H", 0, 1, 2)
    uri = "data:application/octet-stream;base64," + base64.b64encode(blob).decode("ascii")
    doc = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [
            {
                "primitives": [
                    {
                        "attributes": {"POSITION": 0},
                        "indices": 1,
                        "mode": 4,
                    }
                ]
            }
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "max": [1.0, 1.0, 0.0],
                "min": [0.0, 0.0, 0.0],
            },
            {
                "bufferView": 1,
                "componentType": 5123,
                "count": 3,
                "type": "SCALAR",
                "max": [2],
                "min": [0],
            },
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": 36},
            {"buffer": 0, "byteOffset": 36, "byteLength": 6},
        ],
        "buffers": [{"uri": uri, "byteLength": len(blob)}],
    }
    return json.dumps(doc, separators=(",", ":")).encode("utf-8")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def exercise(pair) -> None:
    source = "sources/tri.gltf"
    asset = "assets/tri.glb"
    moved = "assets/props/tri.glb"
    receipt_path = ".engine-imports/tri.json"
    gltf = _triangle_gltf()

    pair.write(source, gltf)
    pair.write(
        "scene.json",
        json.dumps(
            {
                "version": 1,
                "entities": [
                    {"id": "mesh", "shape": "mesh", "asset": asset},
                ],
            },
            separators=(",", ":"),
        ).encode("utf-8"),
    )

    imported = pair.call("asset_import", {"path": source, "name": "tri"})
    assert imported["asset"] == asset
    assert imported["bytes"] > 0
    after = imported["metrics"]["after"]
    assert after["triangles"] == 1
    assert after["primitives"] == 1
    assert after["vertices"] == 3
    assert after["indices"] == 3

    packed = pair.read(asset)
    assert len(packed) == imported["bytes"]
    assert imported["sha256"] == _sha(packed)
    assert packed[:4] == b"glTF"

    receipt = json.loads(pair.read(receipt_path))
    assert receipt["id"] == "tri"
    assert receipt["asset"] == asset
    assert receipt["source"] == source
    assert receipt["sha256"] == imported["sha256"]
    assert receipt["bytes"] == imported["bytes"]
    deps = receipt["dependencies"]
    assert isinstance(deps, list) and any(d.get("path") == source for d in deps)

    inspect = pair.call("asset_links", {"op": "inspect", "source": asset})
    assert inspect["source"] == asset
    rev = inspect["revision"]
    assert isinstance(rev, str) and len(rev) == 64
    assert all(c in "0123456789abcdef" for c in rev)
    affected = inspect["affected"]
    assert receipt_path in affected
    assert "scene.json" in affected

    pair.reject(
        "asset_links",
        {
            "op": "move",
            "source": asset,
            "to": moved,
            "expectedRevision": "0" * 64,
        },
    )
    assert pair.read(asset) == packed

    link_move = pair.call(
        "asset_links",
        {
            "op": "move",
            "source": asset,
            "to": moved,
            "expectedRevision": rev,
        },
    )
    assert link_move["source"] == asset
    assert link_move["to"] == moved
    assert link_move["dryRun"] is False
    assert link_move["affected"] == affected
    assert pair.read(moved) == packed
    pair.reject("read_file", {"path": asset})

    scene = json.loads(pair.read("scene.json"))
    assert scene["entities"][0]["asset"] == moved
    receipt = json.loads(pair.read(receipt_path))
    assert receipt["asset"] == moved
    assert receipt["sha256"] == imported["sha256"]

    # Bad reimport must leave cooked output + receipt untouched.
    pair.write(source, b"{not-gltf")
    pair.reject("asset_import", {"path": source, "name": "tri"})
    assert pair.read(moved) == packed
    assert json.loads(pair.read(receipt_path))["asset"] == moved
    assert json.loads(pair.read(receipt_path))["sha256"] == imported["sha256"]
    pair.reject("read_file", {"path": asset})

    # Healthy reimport after move keeps the relocated asset path.
    pair.write(source, gltf)
    again = pair.call("asset_import", {"path": source, "name": "tri"})
    assert again["asset"] == moved
    assert again["metrics"]["after"]["triangles"] == 1
    cooked = pair.read(moved)
    assert again["sha256"] == _sha(cooked)
    assert again["bytes"] == len(cooked)
    receipt = json.loads(pair.read(receipt_path))
    assert receipt["asset"] == moved
    assert receipt["sha256"] == again["sha256"]
    pair.reject("read_file", {"path": asset})
