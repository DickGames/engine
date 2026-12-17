"""Pair QA for scene authoring + layout tools (stdlib only)."""

from __future__ import annotations

import json


def _bytes(obj) -> bytes:
    return (json.dumps(obj, indent=2) + "\n").encode("utf-8")


def _hex64(value) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(
        c in "0123456789abcdef" for c in value
    )


def _nums(value):
    return [float(n) for n in value]


def exercise(pair) -> None:
    schema = pair.call("scene_schema", {})
    assert isinstance(schema["scene"], dict)
    assert schema["scene"]["required"] == ["version"]
    assert schema["components"] == {}
    assert schema["resources"] == {}

    room = pair.call(
        "room_layout",
        {
            "bounds": [0, 0, 4, 4],
            "radius": 0.21,
            "points": [
                {"id": "start", "at": [0, 2]},
                {"id": "end", "at": [4, 2]},
            ],
            "fixed": [{"id": "post", "center": [2, 0.25], "half": [0.1, 0.2]}],
            "items": [
                {
                    "id": "screen",
                    "half": [0.01, 1.6],
                    "candidates": [[2, 1.6], [2, 2.2], [3, 1.6]],
                }
            ],
        },
    )
    assert room["ok"] is True
    assert isinstance(room["placed"], list) and room["placed"]
    assert isinstance(room["paths"], list) and len(room["paths"]) >= 2
    assert room["rejected"][0]["error"] == "overlap"

    building = pair.call(
        "building_layout",
        {
            "radius": 0.21,
            "height": 1.8,
            "maxRise": 0.2,
            "maxGrade": 0.25,
            "minTread": 0.25,
            "start": "ground/door",
            "floors": [
                {
                    "id": "ground",
                    "y": 0,
                    "bounds": [0, 0, 6, 5],
                    "points": [
                        {"id": "door", "at": [0, 2]},
                        {"id": "landing", "at": [1, 2]},
                    ],
                },
                {
                    "id": "gallery",
                    "y": 2.4,
                    "bounds": [0, 0, 6, 5],
                    "points": [
                        {"id": "landing", "at": [4.6, 2]},
                        {"id": "window", "at": [0, 2]},
                    ],
                    "items": [
                        {
                            "id": "screen",
                            "half": [0.12, 1],
                            "candidates": [[4.6, 2], [2, 2]],
                        }
                    ],
                },
            ],
            "links": [
                {
                    "id": "flight",
                    "kind": "stairs",
                    "steps": 12,
                    "width": 1,
                    "clearance": 2.1,
                    "from": "ground/landing",
                    "to": "gallery/landing",
                }
            ],
        },
    )
    assert building["ok"] is True
    assert _nums(building["floors"][1]["placed"][0]["center"]) == [2.0, 2.0]
    window = next(p for p in building["paths"] if p["id"] == "gallery/window")
    assert window["links"] == ["flight"]
    assert _nums(window["path"][0]) == [0.0, 0.0, 2.0]
    assert _nums(window["path"][-1]) == [0.0, 2.4, 2.0]

    pair.reject("room_layout", {"radius": 0.2, "points": []})
    pair.reject("building_layout", {"floors": [], "links": [], "start": "a"})
    pair.reject("scene_inspect", {})
    pair.reject("scene_undo", {"checkpoint": "0" * 64})
    pair.reject(
        "scene_apply",
        {
            "expectedRevision": "0" * 64,
            "operations": [{"op": "scene", "values": {"gravity": [0, -9.8, 0]}}],
        },
    )

    scene = {"version": 1, "entities": [{"id": "keep", "position": [0, 0, 0]}]}
    original = _bytes(scene)
    pair.write("scene.json", original)

    doc = pair.call("scene_inspect", {})
    assert doc["path"] == "scene.json"
    assert _hex64(doc["revision"])
    assert doc["scene"]["version"] == 1
    rev = doc["revision"]

    one = pair.call("scene_inspect", {"id": "keep"})
    assert one["entity"]["id"] == "keep"
    assert one["revision"] == rev
    pair.reject("scene_inspect", {"id": "missing"})

    preview = pair.call(
        "scene_apply",
        {
            "dryRun": True,
            "expectedRevision": rev,
            "operations": [
                {"op": "add", "entity": {"id": "new", "shape": "box"}},
                {"op": "patch", "id": "keep", "values": {"scale": [2, 2, 2]}},
            ],
        },
    )
    assert preview["dryRun"] is True
    assert preview["revision"] == rev
    assert _hex64(preview["proposedRevision"])
    assert preview["proposedRevision"] != rev
    assert pair.read("scene.json") == original

    applied = pair.call(
        "scene_apply",
        {
            "expectedRevision": rev,
            "operations": [
                {"op": "add", "entity": {"id": "new", "shape": "box"}},
                {"op": "patch", "id": "keep", "values": {"scale": [2, 2, 2]}},
            ],
        },
    )
    assert applied["path"] == "scene.json"
    assert _hex64(applied["checkpoint"])
    assert _hex64(applied["revision"])
    assert applied["revision"] != rev
    changed_ids = {c["id"] for c in applied["changes"] if "id" in c}
    assert "new" in changed_ids and "keep" in changed_ids
    changed = pair.read("scene.json")
    assert changed != original
    assert b'"new"' in changed

    pair.reject(
        "scene_apply",
        {
            "expectedRevision": rev,
            "operations": [{"op": "add", "entity": {"id": "again"}}],
        },
    )

    undone = pair.call("scene_undo", {"checkpoint": applied["checkpoint"]})
    assert undone["path"] == "scene.json"
    assert undone["revision"] == rev
    assert _hex64(undone["checkpoint"])
    assert pair.read("scene.json") == original

    prefab = {"version": 1, "entities": [{"id": "old"}]}
    level = {
        "version": 1,
        "entities": [],
        "instances": [
            {
                "id": "item",
                "source": "prefabs/item.json",
                "overrides": {"old": {"shape": "sphere"}},
            }
        ],
    }
    prefab_bytes = _bytes(prefab)
    level_bytes = _bytes(level)
    pair.write("prefabs/item.json", prefab_bytes)
    pair.write("scene.json", level_bytes)

    rev_p = pair.call("scene_inspect", {"path": "prefabs/item.json"})["revision"]
    rev_l = pair.call("scene_inspect", {"path": "scene.json"})["revision"]

    pair.reject(
        "scene_batch",
        {
            "edits": [
                {
                    "path": "prefabs/item.json",
                    "expectedRevision": rev_p,
                    "operations": [
                        {"op": "remove", "id": "old"},
                        {"op": "add", "entity": {"id": "new"}},
                    ],
                }
            ]
        },
    )

    batched = pair.call(
        "scene_batch",
        {
            "edits": [
                {
                    "path": "prefabs/item.json",
                    "expectedRevision": rev_p,
                    "operations": [
                        {"op": "remove", "id": "old"},
                        {"op": "add", "entity": {"id": "new"}},
                    ],
                },
                {
                    "path": "scene.json",
                    "expectedRevision": rev_l,
                    "operations": [
                        {
                            "op": "scene",
                            "values": {
                                "instances": [
                                    {
                                        "id": "item",
                                        "source": "prefabs/item.json",
                                        "overrides": {"new": {"shape": "sphere"}},
                                    }
                                ]
                            },
                        }
                    ],
                },
            ]
        },
    )
    assert batched.get("dryRun") is False
    assert _hex64(batched["checkpoint"])
    assert [f["path"] for f in batched["files"]] == ["prefabs/item.json", "scene.json"]
    files = {f["path"]: f for f in batched["files"]}
    assert set(files) == {"prefabs/item.json", "scene.json"}
    assert files["prefabs/item.json"]["revision"] != rev_p
    assert files["scene.json"]["revision"] != rev_l
    assert b'"new"' in pair.read("prefabs/item.json")

    pair.call("scene_undo", {"checkpoint": batched["checkpoint"]})
    assert pair.read("scene.json") == level_bytes
    assert pair.read("prefabs/item.json") == prefab_bytes
