"""QA: sprite_atlas, tile_map, game_2d, asset_links2d via pair helper."""

from __future__ import annotations

import binascii
import hashlib
import json
import struct
import zlib


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _png(w: int, h: int, rgba: bytes) -> bytes:
    assert len(rgba) == w * h * 4

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = binascii.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    rows = b"".join(b"\x00" + rgba[y * w * 4 : (y + 1) * w * 4] for y in range(h))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows, 9))
        + chunk(b"IEND", b"")
    )


def _solid(w: int, h: int, color: tuple[int, int, int, int]) -> bytes:
    return _png(w, h, bytes(color) * (w * h))


def _json(obj) -> bytes:
    return (json.dumps(obj, separators=(",", ":")) + "\n").encode()


def _pretty(obj) -> bytes:
    return (json.dumps(obj, indent=2) + "\n").encode()


def _tilemap() -> dict:
    return {
        "width": 4,
        "height": 3,
        "tileWidth": 2,
        "tileHeight": 2,
        "layers": [
            {
                "name": "ground",
                "data": [0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0],
            }
        ],
        "tiles": {"0": {"cost": 1}, "1": {"solid": True}},
    }


def _exercise_sprite_atlas(pair) -> None:
    pair.write("sprites/a.png", _solid(2, 2, (255, 0, 0, 255)))
    pair.write("sprites/b.png", _solid(2, 2, (0, 255, 0, 255)))
    meta = pair.call(
        "sprite_atlas",
        {
            "sprites": [
                {"id": "a", "path": "sprites/a.png", "pivot": [0.25, 0.75], "duration": 40},
                {"id": "b", "path": "sprites/b.png"},
            ],
            "out": "atlas/pack",
            "size": 16,
            "padding": 1,
        },
    )
    assert meta["size"] == 16
    assert meta["padding"] == 1
    assert meta["extrude"] == 0
    assert len(meta["pages"]) == 1
    assert len(meta["frames"]) == 2
    page = meta["pages"][0]
    assert page["path"] == "atlas/pack-0.png"
    assert page["width"] == 16 and page["height"] == 16
    page_bytes = pair.read(page["path"])
    assert page_bytes.startswith(b"\x89PNG")
    assert page["sha256"] == _sha(page_bytes)
    disk = json.loads(pair.read("atlas/pack.json"))
    assert disk == meta
    a, b = meta["frames"]
    assert a["id"] == "a" and a["sourceW"] == 2 and a["duration"] == 40
    assert a["pivot"] == [0.25, 0.75]
    assert b["id"] == "b" and b["duration"] is None and b["pivot"] == [0.5, 0.5]
    pair.reject("sprite_atlas", {"sprites": [], "out": "atlas/empty"})
    pair.reject(
        "sprite_atlas",
        {"sprites": [{"id": "x", "path": "sprites/missing.png"}], "out": "atlas/miss"},
    )
    pair.reject(
        "sprite_atlas",
        {"sprites": [{"id": "a", "path": "sprites/a.png"}], "out": "atlas/pack"},
    )


def _exercise_tile_map(pair) -> None:
    path = "maps/isle.tilemap.json"
    text = _json(_tilemap())
    pair.write(path, text)
    rev = _sha(text)
    full = pair.call("tile_map", {"op": "inspect", "path": path, "layer": "ground"})
    assert full["path"] == path
    assert full["revision"] == rev
    assert full["map"]["width"] == 4
    cell = pair.call(
        "tile_map", {"op": "inspect", "path": path, "layer": "ground", "index": 5}
    )
    assert cell["index"] == 5 and cell["value"] == 1
    assert cell["tile"] == {"solid": True}
    route = pair.call(
        "tile_map", {"op": "path", "path": path, "layer": "ground", "from": 0, "to": 7}
    )
    assert route["cells"] == [0, 1, 2, 6, 7]
    assert route["revision"] == rev
    blocked = pair.call(
        "tile_map", {"op": "path", "path": path, "layer": "ground", "from": 0, "to": 5}
    )
    assert blocked["cells"] == []
    snap = pair.call(
        "tile_map",
        {"op": "snapshot", "path": path, "layer": "ground", "out": "captures/map.png"},
    )
    assert snap["out"] == "captures/map.png"
    assert snap["width"] == 8 and snap["height"] == 6
    assert pair.read("captures/map.png").startswith(b"\x89PNG")
    edit = pair.call(
        "tile_map",
        {
            "op": "edit",
            "path": path,
            "layer": "ground",
            "index": 0,
            "value": 1,
            "expectedRevision": rev,
        },
    )
    assert edit["op"] == "undo" and edit["value"] == 0 and edit["index"] == 0
    assert edit["revision"] == edit["expectedRevision"] == _sha(pair.read(path))
    pair.reject(
        "tile_map",
        {
            "op": "edit",
            "path": path,
            "layer": "ground",
            "index": 1,
            "value": 1,
            "expectedRevision": rev,
        },
    )
    undo = pair.call("tile_map", edit)
    assert undo["op"] == "edit" and undo["value"] == 1
    assert undo["revision"] == rev
    assert pair.read(path) == text
    pair.reject("tile_map", {"op": "inspect", "path": "scene.json", "layer": "ground"})
    pair.reject(
        "tile_map",
        {
            "op": "edit",
            "path": path,
            "layer": "ground",
            "index": 0,
            "value": 9,
            "expectedRevision": rev,
        },
    )


def _exercise_game_2d(pair) -> None:
    pair.write("play.mjs", b"export const n = 1;\n")
    report = pair.call(
        "game_2d", {"op": "inspect", "entry": "play.mjs", "micro": True}
    )
    assert report["op"] == "inspect"
    assert report["entry"] == "play.mjs"
    assert report["micro"] is True
    assert report["imports"] == []
    assert report["actions"] == []
    assert report["files"] == {}
    assert report["state"] is None
    built = pair.call(
        "game_2d",
        {"op": "build", "entry": "play.mjs", "out": "dist", "micro": True},
    )
    assert built["op"] == "build"
    assert built["files"]["html"] == "dist/index.html"
    assert built["files"]["report"] == "dist/report.json"
    html = pair.read("dist/index.html").decode()
    assert 'src="./play.mjs"' in html
    disk = json.loads(pair.read("dist/report.json"))
    assert disk["op"] == "build" and disk["entry"] == "play.mjs"
    pair.reject("game_2d", {"op": "inspect", "entry": "missing.mjs"})
    pair.reject("game_2d", {"op": "nope", "entry": "play.mjs"})
    pair.reject("game_2d", {"op": "build", "entry": "play.mjs"})


def _exercise_asset_links2d(pair) -> None:
    pair.write("assets/beacon.png", b"beacon-bytes")
    pair.write("assets/chime.ogg", b"chime-bytes")
    pair.write("main.mjs", b"export {};\n")
    manifest = {
        "version": 1,
        "id": "harbor",
        "title": "Harbor",
        "width": 320,
        "height": 180,
        "entry": "main.mjs",
        "renderer": "canvas",
        "start": "port",
        "scenes": {"port": "scenes/port.scene.json"},
        "assets": {
            "beacon": "assets/beacon.png",
            "chime": "assets/chime.ogg",
            "sheet": "atlas/sheet.json",
        },
    }
    scene = {
        "version": 1,
        "prefabs": {
            "marker": {
                "width": 16,
                "height": 16,
                "components": {"sprite": {"src": "assets/beacon.png"}},
            }
        },
        "nodes": [
            {
                "id": "note",
                "components": {"label": {"text": "assets/beacon.png"}},
            },
            {
                "id": "beacon",
                "prefab": "marker",
                "x": 8,
                "y": 8,
                "components": {"sprite": {"src": "assets/beacon.png", "frame": 0}},
            },
        ],
    }
    atlas = {
        "size": 16,
        "padding": 1,
        "extrude": 0,
        "pages": [
            {"path": "atlas/sheet-0.png", "sha256": "abc", "width": 16, "height": 16}
        ],
        "frames": [
            {
                "id": "beacon",
                "path": "assets/beacon.png",
                "page": 0,
                "x": 1,
                "y": 1,
                "w": 8,
                "h": 8,
            },
            {
                "id": "other",
                "path": "assets/other.png",
                "page": 0,
                "x": 0,
                "y": 0,
                "w": 1,
                "h": 1,
            },
        ],
    }
    pair.write("project.2d.json", _pretty(manifest))
    pair.write("scenes/port.scene.json", _pretty(scene))
    pair.write("atlas/sheet.json", _pretty(atlas))
    before = pair.call(
        "asset_links2d", {"op": "inspect", "source": "assets/beacon.png"}
    )
    assert before["source"] == "assets/beacon.png"
    assert set(before["affected"]) == {
        "atlas/sheet.json",
        "project.2d.json",
        "scenes/port.scene.json",
    }
    assert len(before["revision"]) == 64
    dry = pair.call(
        "asset_links2d",
        {
            "op": "move",
            "source": "assets/beacon.png",
            "to": "assets/sprites/beacon.png",
            "dryRun": True,
        },
    )
    assert dry["dryRun"] is True
    assert dry["to"] == "assets/sprites/beacon.png"
    assert dry["revision"] == before["revision"]
    assert dry["proposedRevision"] != before["revision"]
    assert pair.read("assets/beacon.png") == b"beacon-bytes"
    moved = pair.call(
        "asset_links2d",
        {
            "op": "move",
            "source": "assets/beacon.png",
            "to": "assets/sprites/beacon.png",
            "expectedRevision": before["revision"],
        },
    )
    assert moved["dryRun"] is False
    assert moved["source"] == "assets/beacon.png"
    assert moved["to"] == "assets/sprites/beacon.png"
    assert moved["revision"] == moved["proposedRevision"] == dry["proposedRevision"]
    assert pair.read("assets/sprites/beacon.png") == b"beacon-bytes"
    project = json.loads(pair.read("project.2d.json"))
    assert project["assets"]["beacon"] == "assets/sprites/beacon.png"
    assert project["assets"]["chime"] == "assets/chime.ogg"
    port = json.loads(pair.read("scenes/port.scene.json"))
    assert port["prefabs"]["marker"]["components"]["sprite"]["src"] == (
        "assets/sprites/beacon.png"
    )
    assert port["nodes"][0]["components"]["label"]["text"] == "assets/beacon.png"
    sheet = json.loads(pair.read("atlas/sheet.json"))
    assert sheet["frames"][0]["path"] == "assets/sprites/beacon.png"
    assert sheet["frames"][1]["path"] == "assets/other.png"
    pair.reject(
        "asset_links2d", {"op": "inspect", "source": "assets/missing.png"}
    )
    pair.reject(
        "asset_links2d",
        {
            "op": "inspect",
            "source": "assets/sprites/beacon.png",
            "to": "assets/x.png",
        },
    )
    pair.reject(
        "asset_links2d",
        {
            "op": "move",
            "source": "assets/sprites/beacon.png",
            "to": "assets/beacon.png",
            "expectedRevision": before["revision"],
        },
    )


def exercise(pair) -> None:
    _exercise_sprite_atlas(pair)
    _exercise_tile_map(pair)
    _exercise_game_2d(pair)
    _exercise_asset_links2d(pair)
