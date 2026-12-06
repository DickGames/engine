#!/usr/bin/env python3
"""Verify the portable release set; --play drives the unpacked games in Chrome."""
import argparse
import hashlib
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

from package import DEMOS

SDK = Path(__file__).resolve().parents[1]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(out, game, temp, play):
    name = "engine-sdk-source.zip" if not game else f"engine-sdk-{game}-web.zip"
    archive = out / name
    expected = (out / (name + ".sha256")).read_text().strip().split()
    require(expected == [hashlib.sha256(archive.read_bytes()).hexdigest(), name], f"SHA-256 mismatch in {name}")
    with zipfile.ZipFile(archive) as z:
        require(z.testzip() is None, f"CRC mismatch in {name}")
        paths = set(z.namelist())
        require(len(paths) == len(z.namelist()), f"Duplicate entries in {name}")
        for path in paths:
            p = PurePosixPath(path)
            require(not p.is_absolute() and ".." not in p.parts and "\\" not in path, f"Invalid path {path}")
            require(not any(x in {".git", "node_modules", ".engine-cache", "target", ".godot"} for x in p.parts), path)
        if not game:
            for entry in ("LICENSE", "Cargo.lock", "Cargo.toml", "tools/cli.mjs", "examples/blank/scene.json",
                          "tools/package-lock.json", "qa/package.py", "docs/distribution.md",
                          "docs/feature-parity.md", "examples/relay/ui.json", "examples/switchpost/scene.json",
                          "examples/switchpost/Cargo.lock", "examples/switchpost/src/logic.rs",
                          "examples/switchpost/assets/surveyor.glb", "examples/switchpost/prefabs/workbench.json",
                          "examples/switchpost/sources/make_surveyor.py"):
                require("engine-sdk/" + entry in paths, f"Missing SDK entry {entry}")
            return {"archive": name, "files": len(paths)}
        for entry in ("LICENSE.engine-sdk.txt", "THIRD-PARTY-NOTICES.txt", "licenses/rust/COPYRIGHT-library.html",
                      "scene.json", "index.html", "game.js", "game_viewer.js", "player.js", "diagnostics.js", "player-ui.js", "player-audio.mjs", "input-bindings.mjs", "district-cache.mjs", "adaptive-profile.mjs"):
            require(entry in paths, f"Missing {entry} in {name}")
        for wasm in ("game_bg.wasm", "game_viewer_bg.wasm"):
            require(z.read(wasm)[:8] == b"\0asm\x01\0\0\0", f"Unexpected Wasm header in {wasm}")
        crates = json.loads(z.read("licenses/index.json"))
        expected_crates = {"wgpu", "wasm-bindgen"}
        if game in {"arcade", "puzzle", "switchpost"}:
            expected_crates.add("rapier3d")
        require(expected_crates <= {p["name"] for p in crates}, "Incomplete crate inventory")
        for p in crates:
            require(p["notices"], f"Missing license for {p['name']}")
            for notice in p["notices"]:
                path = notice["path"]
                require(Path(path).stem == hashlib.sha256(z.read(path)).hexdigest(), f"Corrupt notice {path}")
        result = {"archive": name, "files": len(paths), "upstream_packages": len(crates)}
        if game == "puzzle":
            json.loads(z.read("assets/next.json"))
        if game == "relay":
            for path in ("ui.json", "scenes/inlet.json", "scenes/ridge.json", "save-slots.js", "ui-layout.mjs"):
                require(path in paths, f"Missing campaign resource {path}")
            require(not json.loads(z.read("scene.json")).get("instances"), "Expected compiled scene")
        if game == "switchpost":
            scene = json.loads(z.read("scene.json"))
            roster = {entity["id"]: entity for entity in scene["entities"]}
            require(scene.get("navigation", {}).get("rows"), "Missing authored navigation surface")
            for id in ("ada", "lev"):
                character = roster[id]
                require(character["animator"]["states"] and character["asset"] in paths, f"Missing animated character {id}")
            for id in ("north/fixture", "south/fixture"):
                require(len(roster[id]["body"]["colliders"]) > 1, f"Missing compound obstacle {id}")
            require("ui.json" in paths, "Missing dispatch controls")
        if not play:
            return result
        project = temp / game
        z.extractall(project / "dist")
    if game == "puzzle":
        replay = SDK / "tools/puzzle-replay.json"
    elif game == "relay":
        replay = project / "replay.json"
        replay.write_text(json.dumps([{"input":{"x":1},"ticks":18},{"input":{"interact":True},"ticks":1},{"input":{"x":1},"ticks":18}]))
    elif game == "switchpost":
        replay = project / "replay.json"
        replay.write_text(json.dumps([
            {"input": {"commands": commands}, "ticks": 480}
            for commands in (["east"], ["west"], ["lev", "west"], ["east"])
        ]))
    else:
        replay = project / "replay.json"
        replay.write_text('[{"input":{"interact":true},"ticks":100}]')
    raw = subprocess.check_output(["node", str(SDK / "tools/cli.mjs"), "play", str(project), str(replay)])
    report = json.loads(raw)
    state = report["state"]
    require(not report["errors"], str(report["errors"]))
    hud = state["frame"]["hud"]
    require(hud["score"] >= 10 if game == "arcade" else hud["status"] == "won", f"Unexpected gameplay result {hud}")
    result.update(tick=state["frame"]["tick"], status=hud["status"], score=hud["score"], backend=state["backend"])
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("out", type=Path)
    p.add_argument("--play", action="store_true")
    args = p.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        result = [verify(args.out.resolve(), game, Path(temp), args.play) for game in (None, *DEMOS)]
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
