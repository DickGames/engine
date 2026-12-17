"""Pair QA for project_2d create/inspect/apply/registry/batch/import/build."""

from __future__ import annotations

import hashlib
import json

PLUGIN = b"export function setup() { return () => {} }\n"


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _json(obj) -> bytes:
    return (json.dumps(obj, indent=2) + "\n").encode("utf-8")


def exercise(pair) -> None:
    created = pair.call(
        "project_2d",
        {
            "op": "create",
            "id": "harbor",
            "title": "Harbor",
            "language": "ts",
            "width": 320,
            "height": 180,
        },
    )
    assert created["version"] == 1
    assert created["id"] == "harbor"
    assert created["entry"] == "main.ts"
    assert created["start"] == "level"
    assert created["scenes"] == {"level": "level.scene.json"}
    assert created["assets"] == {}
    assert pair.read("main.ts")
    assert pair.read("sdk/2d/frame.d.mts")
    pair.reject("project_2d", {"op": "create"})

    scene0 = pair.read("level.scene.json")
    rev0 = _sha(scene0)
    inspected = pair.call("project_2d", {"op": "inspect"})
    assert inspected["revision"] == rev0
    assert len(inspected["nodes"]) == 1
    assert inspected["nodes"][0]["path"] == "beacon"
    assert inspected["nodes"][0]["x"] == 32
    assert inspected["nodes"][0]["y"] == 32

    dry = pair.call(
        "project_2d",
        {
            "op": "apply",
            "expectedRevision": rev0,
            "dryRun": True,
            "changes": [{"node": "beacon", "set": {"x": 99}}],
        },
    )
    assert dry["dryRun"] is True
    assert dry["revision"] != rev0
    assert dry["undo"]["op"] == "undo"
    assert dry["undo"]["scene"] == "level"
    assert pair.read("level.scene.json") == scene0

    applied = pair.call(
        "project_2d",
        {
            "op": "apply",
            "expectedRevision": rev0,
            "changes": [{"node": "beacon", "set": {"x": 99}}],
        },
    )
    rev1 = applied["revision"]
    assert rev1 != rev0
    assert applied["undo"]["op"] == "undo"
    assert applied["undo"]["scene"] == "level"
    assert applied["undo"]["expectedRevision"] == rev1
    assert applied["undo"]["source"] == scene0.decode("utf-8")
    scene1 = pair.read("level.scene.json")
    assert _sha(scene1) == rev1
    assert json.loads(scene1)["nodes"][0]["x"] == 99

    pair.reject(
        "project_2d",
        {
            "op": "apply",
            "expectedRevision": rev0,
            "changes": [{"node": "beacon", "set": {"x": 1}}],
        },
    )
    assert pair.read("level.scene.json") == scene1

    undone = pair.call("project_2d", applied["undo"])
    assert undone["revision"] == rev0
    assert pair.read("level.scene.json") == scene0

    validated = pair.call("project_2d", {"op": "validate"})
    assert validated["project"]["entry"] == "main.ts"
    assert validated["nodes"] == 1
    assert validated["assets"] == []
    modules = validated["modules"]
    assert "main.ts.js" in modules
    assert any("sdk/2d/frame" in m for m in modules)
    assert any("sdk/2d/paint" in m for m in modules)

    for pkg_id, requires in (("base", []), ("extra", ["base"])):
        pair.write(
            f"extensions/{pkg_id}/plugin.json",
            _json(
                {
                    "id": pkg_id,
                    "api": 1,
                    "requires": requires,
                    "entry": "setup.mjs",
                }
            ),
        )
        pair.write(f"extensions/{pkg_id}/setup.mjs", PLUGIN)

    discovered = pair.call("project_2d", {"op": "registry", "action": "discover"})
    assert [p["id"] for p in discovered["packages"]] == ["base", "extra"]

    enabled = pair.call(
        "project_2d",
        {"op": "registry", "action": "enable", "packages": ["extra"]},
    )
    assert enabled["enabled"] == ["base", "extra"]
    assert enabled["module"] == ".mauri2d/registry.mjs"
    lock = json.loads(pair.read(".mauri2d/registry.lock.json"))
    assert lock["version"] == 1
    assert lock["enabled"] == ["base", "extra"]
    mod = pair.read(".mauri2d/registry.mjs").decode("utf-8")
    assert "../extensions/base/setup.mjs" in mod

    assert pair.call("project_2d", {"op": "registry", "action": "inspect"})[
        "enabled"
    ] == ["base", "extra"]
    assert pair.call(
        "project_2d",
        {"op": "registry", "action": "disable", "packages": ["base"]},
    )["enabled"] == []

    rev = pair.call("project_2d", {"op": "inspect", "node": "beacon"})["revision"]
    assert rev == rev0
    edits = [
        {
            "scene": "level.scene.json",
            "expectedRevision": rev,
            "changes": [
                {"insert": {"id": "buoy", "prefab": "marker", "x": 64, "y": 48}},
                {
                    "node": "beacon",
                    "components": {"merge": {"hint": {"text": "dock"}}},
                },
            ],
        }
    ]
    batch_dry = pair.call("project_2d", {"op": "batch", "dryRun": True, "edits": edits})
    assert batch_dry["dryRun"] is True
    assert pair.read("level.scene.json") == scene0

    batched = pair.call("project_2d", {"op": "batch", "edits": edits})
    scene_b = pair.read("level.scene.json")
    assert batched["revisions"]["level.scene.json"] == _sha(scene_b)
    doc_b = json.loads(scene_b)
    assert any(n.get("id") == "buoy" for n in doc_b["nodes"])
    beacon = next(n for n in doc_b["nodes"] if n.get("id") == "beacon")
    assert beacon["components"]["hint"]["text"] == "dock"

    pair.reject(
        "project_2d",
        {
            "op": "batch",
            "edits": [
                {
                    "scene": "level.scene.json",
                    "expectedRevision": rev,
                    "changes": [{"node": "beacon", "set": {"x": 1}}],
                }
            ],
        },
    )
    assert pair.read("level.scene.json") == scene_b

    restored = pair.call("project_2d", batched["undo"])
    assert restored["revisions"]["level.scene.json"] == rev0
    assert pair.read("level.scene.json") == scene0

    imported = pair.call("project_2d", {"op": "import"})
    assert imported["project"]["entry"] == "main.ts"
    assert "level" in imported["index"]["changed"]
    assert imported["index"]["unused"] == []
    assert b'"level"' in pair.read(".engine-cache/content/index.json")
    assert pair.call("project_2d", {"op": "import"})["index"]["changed"] == []

    built = pair.call("project_2d", {"op": "build"})
    assert built["project"]["entry"] == "main.ts"
    assert built["nodes"] == 1
    assert built["assets"] == []
    assert "main.ts.js" in built["modules"]
    assert "content" in built
    html = pair.read("dist/index.html")
    assert b"<canvas" in html and b"Harbor" in html
    assert pair.read("dist/index.html") == html
    assert pair.read("dist/main.ts.js")
    assert pair.read("dist/mauri-start.mjs")
