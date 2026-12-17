#!/usr/bin/env python3
"""Integration QA for mauri Rust CLI 3D scene + WebGPU/native game_route.

Usage:
  python qa/mauri-routes.py /path/to/mauri [--native]
  python qa/mauri-routes.py --self-test

Creates an isolated temp project via `new-rust`, sets MAURI_SDK to this Engine
checkout, and puts Cargo and system linker tools on PATH (no node/bun). Verifies
scene_inspect → dry-run → apply → stale reject → rebuild → WebGPU game_route
(with screenshot + tick checks) → undo → rebuild/capture matching the original.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
SCENE_REL = "scene.json"
PLAYER_ID = "player"
EDIT_COLOR = [1.0, 0.15, 0.1, 1.0]
MOVE_TICKS = 20
# blank logic: position.x += input.x * DT * 3 with DT = 1/60 → 20 ticks @ x=1 → 1.0
POS_X_MIN = 0.99
POS_X_MAX = 1.01
BUILD_TIMEOUT = 900
ROUTE_TIMEOUT = 300
CALL_TIMEOUT = 120

KEEP_ENV = (
    "HOME",
    "USERPROFILE",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "CARGO",
    "WASM_BINDGEN",
    "RUSTUP",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SystemRoot",
    "WINDIR",
    "MAURI_CHROME",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "XAUTHORITY",
    "LOCALAPPDATA",
    "APPDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
)


def cargo_bin_dir() -> Path:
    cargo = shutil.which("cargo")
    if cargo:
        return Path(cargo).resolve().parent
    home = os.environ.get("CARGO_HOME") or os.path.join(os.path.expanduser("~"), ".cargo")
    candidate = Path(home) / "bin"
    if (candidate / ("cargo.exe" if os.name == "nt" else "cargo")).is_file():
        return candidate.resolve()
    raise FileNotFoundError("cargo not found; install Rust stable or set PATH/CARGO_HOME")


def isolate_env(home: Path, target_dir: Path, cargo_bins: Path) -> dict[str, str]:
    env = {key: os.environ[key] for key in KEEP_ENV if key in os.environ}
    env["HOME"] = str(home)
    env["USERPROFILE"] = str(home)
    env["TMPDIR"] = str(home / "tmp")
    env["TMP"] = str(home / "tmp")
    env["TEMP"] = str(home / "tmp")
    env["PATH"] = os.pathsep.join((str(cargo_bins), os.defpath))
    env.setdefault("CARGO_HOME", str(Path.home() / ".cargo"))
    env.setdefault("RUSTUP_HOME", str(Path.home() / ".rustup"))
    if "CARGO_NET_OFFLINE" in os.environ:
        env["CARGO_NET_OFFLINE"] = os.environ["CARGO_NET_OFFLINE"]
    env["MAURI_SDK"] = str(ENGINE)
    env["CARGO_TARGET_DIR"] = str(target_dir)
    (home / "tmp").mkdir(parents=True, exist_ok=True)
    target_dir.mkdir(parents=True, exist_ok=True)
    return env


def is_png(data: bytes) -> bool:
    return data.startswith(PNG_MAGIC)


def route_steps() -> list[dict]:
    return [
        {
            "ticks": MOVE_TICKS,
            "input": {"x": 1},
            "checks": [
                {
                    "entity": PLAYER_ID,
                    "path": ["position", "0"],
                    "min": POS_X_MIN,
                    "max": POS_X_MAX,
                },
                {
                    "entity": PLAYER_ID,
                    "path": ["position", "1"],
                    "min": -0.01,
                    "max": 0.01,
                },
            ],
            "capture": True,
        }
    ]


def patch_operations(color: list[float]) -> list[dict]:
    return [{"op": "patch", "id": PLAYER_ID, "values": {"color": color}}]


def first_json_line(text: str) -> dict:
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("{") or line.startswith("["):
            return json.loads(line)
    raise ValueError(f"no JSON object in stdout: {text[:400]!r}")


def run_mauri(
    binary: Path,
    args: list[str],
    env: dict[str, str],
    cwd: Path,
    timeout: int,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(binary), *args],
        env=env,
        cwd=str(cwd),
        text=True,
        encoding="utf8",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )


def call_ok(
    binary: Path,
    env: dict[str, str],
    cwd: Path,
    project: Path,
    tool: str,
    payload: dict,
    timeout: int = CALL_TIMEOUT,
) -> dict:
    result = run_mauri(
        binary,
        ["call", tool, str(project), json.dumps(payload, separators=(",", ":"))],
        env,
        cwd,
        timeout,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"{tool} failed ({result.returncode}): {detail[:800]}")
    return first_json_line(result.stdout)


def call_fail(
    binary: Path,
    env: dict[str, str],
    cwd: Path,
    project: Path,
    tool: str,
    payload: dict,
    timeout: int = CALL_TIMEOUT,
) -> str:
    result = run_mauri(
        binary,
        ["call", tool, str(project), json.dumps(payload, separators=(",", ":"))],
        env,
        cwd,
        timeout,
    )
    if result.returncode == 0:
        raise RuntimeError(f"{tool} unexpectedly succeeded: {result.stdout[:400]}")
    return (result.stderr or result.stdout or "").strip()


def new_rust_project(binary: Path, env: dict[str, str], cwd: Path, project: Path) -> dict:
    result = run_mauri(binary, ["new-rust", str(project)], env, cwd, CALL_TIMEOUT)
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"new-rust failed: {detail[:800]}")
    return first_json_line(result.stdout)


def game_build(binary: Path, env: dict[str, str], cwd: Path, project: Path) -> dict:
    return call_ok(binary, env, cwd, project, "game_build", {}, timeout=BUILD_TIMEOUT)


def game_route(
    binary: Path,
    env: dict[str, str],
    cwd: Path,
    project: Path,
    renderer: str,
) -> dict:
    payload = {
        "renderer": renderer,
        "width": 640,
        "height": 360,
        "trace": False,
        "steps": route_steps(),
    }
    report = call_ok(
        binary, env, cwd, project, "game_route", payload, timeout=ROUTE_TIMEOUT
    )
    if report.get("passed") is not True:
        raise RuntimeError(f"game_route ({renderer}) did not pass: {json.dumps(report)[:800]}")
    if int(report.get("tick") or 0) != MOVE_TICKS:
        raise RuntimeError(
            f"game_route ({renderer}) tick={report.get('tick')}, expected {MOVE_TICKS}"
        )
    return report


def load_frame_pngs(project: Path, report: dict) -> list[bytes]:
    frames = report.get("frames") or []
    if not frames:
        raise RuntimeError("game_route report missing frames/screenshots")
    out: list[bytes] = []
    for frame in frames:
        rel = frame.get("path")
        if not isinstance(rel, str):
            raise RuntimeError(f"frame missing path: {frame}")
        data = (project / rel).read_bytes()
        if not is_png(data):
            raise RuntimeError(f"capture is not PNG: {rel}")
        if int(frame.get("tick") or -1) != MOVE_TICKS:
            raise RuntimeError(f"frame tick mismatch: {frame}")
        out.append(data)
    return out


def scene_bytes(project: Path) -> bytes:
    return (project / SCENE_REL).read_bytes()


def verify_authoring(
    binary: Path,
    env: dict[str, str],
    cwd: Path,
    project: Path,
    original: bytes,
) -> str:
    inspected = call_ok(
        binary, env, cwd, project, "scene_inspect", {"id": PLAYER_ID}
    )
    revision = inspected["revision"]
    if inspected.get("entity", {}).get("id") != PLAYER_ID:
        raise RuntimeError(f"inspect missing player: {inspected}")
    if scene_bytes(project) != original:
        raise RuntimeError("scene changed during inspect")

    apply_args = {
        "expectedRevision": revision,
        "operations": patch_operations(EDIT_COLOR),
    }
    dry = call_ok(
        binary, env, cwd, project, "scene_apply", {**apply_args, "dryRun": True}
    )
    if dry.get("dryRun") is not True:
        raise RuntimeError(f"dry-run missing flag: {dry}")
    if dry.get("revision") != revision:
        raise RuntimeError("dry-run revision drifted")
    if "proposedRevision" not in dry:
        raise RuntimeError("dry-run missing proposedRevision")
    if scene_bytes(project) != original:
        raise RuntimeError("dry-run wrote the scene")

    applied = call_ok(binary, env, cwd, project, "scene_apply", apply_args)
    if applied.get("revision") != dry.get("proposedRevision"):
        raise RuntimeError("apply revision != dry-run proposedRevision")
    checkpoint = applied.get("checkpoint")
    if not isinstance(checkpoint, str) or len(checkpoint) != 64:
        raise RuntimeError(f"apply missing checkpoint: {applied}")
    if scene_bytes(project) == original:
        raise RuntimeError("apply left scene unchanged")

    err = call_fail(binary, env, cwd, project, "scene_apply", apply_args)
    if "conflict" not in err.lower() and "revision" not in err.lower():
        raise RuntimeError(f"stale apply error unexpected: {err[:400]}")
    return checkpoint


def restore_original(
    binary: Path,
    env: dict[str, str],
    cwd: Path,
    project: Path,
    checkpoint: str,
    original: bytes,
) -> None:
    call_ok(binary, env, cwd, project, "scene_undo", {"checkpoint": checkpoint})
    if scene_bytes(project) != original:
        raise RuntimeError("undo did not restore exact original scene.json")


def run_suite(binary: Path, native: bool) -> dict:
    with tempfile.TemporaryDirectory(prefix="mauri-routes-") as tmp:
        root = Path(tmp)
        if root.resolve() == ENGINE.resolve() or ENGINE.resolve() in root.resolve().parents:
            raise RuntimeError("temp root resolved inside engine checkout")
        home = root / "home"
        home.mkdir()
        target = root / "cargo-target"
        project = root / "game"
        env = isolate_env(home, target, cargo_bin_dir())
        if "node" in env["PATH"].lower() or "bun" in env["PATH"].lower():
            raise RuntimeError("PATH must not include node/bun")

        created = new_rust_project(binary, env, root, project)
        if not (project / "Cargo.toml").is_file() or not (project / SCENE_REL).is_file():
            raise RuntimeError(f"new-rust incomplete: {created}")
        original = scene_bytes(project)

        game_build(binary, env, root, project)
        baseline = game_route(binary, env, root, project, "webgpu")
        baseline_pngs = load_frame_pngs(project, baseline)

        checkpoint = verify_authoring(binary, env, root, project, original)
        game_build(binary, env, root, project)
        edited = game_route(binary, env, root, project, "webgpu")
        edited_pngs = load_frame_pngs(project, edited)
        if edited_pngs == baseline_pngs:
            raise RuntimeError("edited capture matched baseline; color edit had no visual effect")

        restore_original(binary, env, root, project, checkpoint, original)
        game_build(binary, env, root, project)
        restored = game_route(binary, env, root, project, "webgpu")
        restored_pngs = load_frame_pngs(project, restored)
        if restored_pngs != baseline_pngs:
            raise RuntimeError("restored WebGPU capture did not match exact original")
        if scene_bytes(project) != original:
            raise RuntimeError("scene.json drifted after restored rebuild/route")

        native_ok = None
        if native:
            native_report = game_route(binary, env, root, project, "native")
            native_pngs = load_frame_pngs(project, native_report)
            if not native_pngs:
                raise RuntimeError("native route produced no screenshots")
            native_ok = True

        return {
            "ok": True,
            "webgpu": True,
            "native": native_ok,
            "ticks": MOVE_TICKS,
            "frames": len(baseline_pngs),
            "sdk": str(ENGINE),
        }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "binary",
        nargs="?",
        help="compiled mauri executable",
    )
    parser.add_argument(
        "--native",
        action="store_true",
        help="also run game_route with renderer=native",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="run focused unit tests and exit",
    )
    return parser.parse_args(argv)


class RouteHelperTests(unittest.TestCase):
    def test_is_png_magic(self):
        self.assertTrue(is_png(PNG_MAGIC + b"rest"))
        self.assertFalse(is_png(b"not-a-png"))

    def test_route_steps_shape(self):
        steps = route_steps()
        self.assertEqual(len(steps), 1)
        step = steps[0]
        self.assertEqual(step["ticks"], MOVE_TICKS)
        self.assertEqual(step["input"]["x"], 1)
        self.assertTrue(step["capture"])
        check = step["checks"][0]
        self.assertEqual(check["entity"], PLAYER_ID)
        self.assertEqual(check["path"], ["position", "0"])

    def test_isolate_env_path_excludes_js_bins(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cargo_bins = root / "cargo-bin"
            cargo_bins.mkdir()
            env = isolate_env(root / "home", root / "target", cargo_bins)
            self.assertEqual(env["PATH"].split(os.pathsep)[0], str(cargo_bins))
            self.assertEqual(env["MAURI_SDK"], str(ENGINE))
            self.assertNotIn("node", env["PATH"].lower())
            self.assertNotIn("bun", env["PATH"].lower())
            self.assertTrue(Path(env["CARGO_TARGET_DIR"]).is_dir())

    def test_patch_operations_preserve_id(self):
        ops = patch_operations(EDIT_COLOR)
        self.assertEqual(ops[0]["op"], "patch")
        self.assertEqual(ops[0]["id"], PLAYER_ID)
        self.assertNotIn("id", ops[0]["values"])


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(RouteHelperTests)
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        return 0 if result.wasSuccessful() else 1
    if not args.binary:
        print(
            "usage: python qa/mauri-routes.py /path/to/mauri [--native]\n"
            "       python qa/mauri-routes.py --self-test",
            file=sys.stderr,
        )
        return 2
    binary = Path(args.binary).resolve(strict=True)
    report = run_suite(binary, native=args.native)
    print(json.dumps(report, separators=(",", ":"), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
