#!/usr/bin/env python3
"""Resolve the Rust ``mauri`` executable and invoke catalog tools from QA scripts."""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import unittest
import unittest.mock
from pathlib import Path
from typing import Any, Mapping, MutableMapping, Sequence

ENGINE = Path(__file__).resolve().parents[1]
_COMMAND_NAME = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def engine_root(sdk: str | Path | None = None) -> Path:
    return Path(sdk).resolve() if sdk is not None else ENGINE


def mauri(sdk: str | Path | None = None) -> str:
    """Absolute path to the ``mauri`` binary (``MAURI_BIN``, then ``sdk/tools/mauri/target``, then PATH)."""
    override = os.environ.get("MAURI_BIN")
    if override:
        path = Path(override).expanduser()
        if not path.is_file():
            raise FileNotFoundError(f"MAURI_BIN is not a file: {path}")
        return str(path.resolve())

    root = engine_root(sdk)
    exe = "mauri.exe" if os.name == "nt" else "mauri"
    for profile in ("release", "debug"):
        candidate = root / "tools" / "mauri" / "target" / profile / exe
        if candidate.is_file():
            return str(candidate.resolve())

    found = shutil.which("mauri")
    if found:
        return str(Path(found).resolve())
    raise FileNotFoundError(
        "mauri executable not found: set MAURI_BIN, build tools/mauri, or install mauri on PATH"
    )


def first_json_line(text: str) -> Any:
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("{") or stripped.startswith("["):
            return json.loads(stripped)
    raise ValueError(f"no JSON object in stdout: {text[:400]!r}")


def mauri_call(
    binary: str | Path,
    project: str | Path,
    tool: str,
    args: Mapping[str, Any] | None = None,
    *,
    env: Mapping[str, str] | None = None,
    cwd: str | Path | None = None,
    timeout: float | None = None,
) -> Any:
    payload = dict(args or {})
    cmd = [
        str(binary),
        "call",
        tool,
        str(project),
        json.dumps(payload, separators=(",", ":")),
    ]
    result = subprocess.run(
        cmd,
        env=None if env is None else dict(env),
        cwd=None if cwd is None else str(cwd),
        text=True,
        encoding="utf8",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"{tool} failed ({result.returncode}): {detail[:800]}")
    return first_json_line(result.stdout)


def normalize_route_input(value: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """Mirror ``tools/preview.mjs`` ``normalizeInput`` for Rust ``game_route`` steps."""
    if not isinstance(value, dict):
        raise ValueError("Expected an action object")
    result: dict[str, Any] = {}
    for key in ("x", "z"):
        number = value.get(key, 0)
        if not isinstance(number, (int, float)) or not math.isfinite(number) or number < -1 or number > 1:
            raise ValueError(f"{key} must be between -1 and 1")
        result[key] = number
    for key in ("interact", "restart"):
        if key in value and not isinstance(value[key], bool):
            raise ValueError(f"{key} must be boolean")
        result[key] = bool(value.get(key, False))
    commands = value.get("commands")
    if commands is not None:
        if (
            not isinstance(commands, list)
            or len(commands) > 64
            or not all(isinstance(cmd, str) and _COMMAND_NAME.fullmatch(cmd) for cmd in commands)
        ):
            raise ValueError("commands must be a list of up to 64 valid UI command names")
        result["commands"] = list(commands)
    return result


def normalize_route_steps(steps: Sequence[MutableMapping[str, Any]]) -> None:
    if not isinstance(steps, list) or not steps or len(steps) > 512:
        raise ValueError("Expected 1..512 route steps")
    for step in steps:
        if not isinstance(step, dict):
            raise ValueError("Invalid route step")
        if "walk" in step:
            if "input" in step:
                raise ValueError("walk supplies input")
        elif "input" in step:
            step["input"] = normalize_route_input(step["input"])


def load_route_steps(path: str | Path) -> list[dict[str, Any]]:
    steps = json.loads(Path(path).read_text(encoding="utf8"))
    if not isinstance(steps, list):
        raise ValueError("Route steps file must contain a JSON array")
    normalize_route_steps(steps)
    return steps


def game_route(
    binary: str | Path,
    project: str | Path,
    steps: str | Path | Sequence[MutableMapping[str, Any]],
    options: Mapping[str, Any] | None = None,
    **subprocess_kw: Any,
) -> dict[str, Any]:
    if isinstance(steps, (str, Path)):
        step_list: list[dict[str, Any]] = load_route_steps(steps)
    else:
        step_list = [dict(step) for step in steps]
        normalize_route_steps(step_list)
    payload = dict(options or {})
    payload["steps"] = step_list
    report = mauri_call(binary, project, "game_route", payload, **subprocess_kw)
    if not isinstance(report, dict):
        raise RuntimeError("game_route did not return an object")
    return report


def new_rust_project(
    binary: str | Path,
    project: str | Path,
    *,
    env: Mapping[str, str] | None = None,
    cwd: str | Path | None = None,
    timeout: float | None = None,
) -> dict[str, Any]:
    result = subprocess.run(
        [str(binary), "new-rust", str(project)],
        env=None if env is None else dict(env),
        cwd=None if cwd is None else str(cwd),
        text=True,
        encoding="utf8",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise RuntimeError(f"new-rust failed ({result.returncode}): {detail[:800]}")
    return first_json_line(result.stdout)


def asset_import(
    binary: str | Path,
    project: str | Path,
    path: str,
    *,
    name: str | None = None,
    preview: bool | None = None,
    env: Mapping[str, str] | None = None,
    cwd: str | Path | None = None,
    timeout: float | None = None,
) -> dict[str, Any]:
    args: dict[str, Any] = {"path": path}
    if name is not None:
        args["name"] = name
    if preview is not None:
        args["preview"] = preview
    report = mauri_call(binary, project, "asset_import", args, env=env, cwd=cwd, timeout=timeout)
    if not isinstance(report, dict):
        raise RuntimeError("asset_import did not return an object")
    return report


class MauriBinaryTests(unittest.TestCase):
    def test_mauri_bin_override(self):
        with unittest.mock.patch.dict(os.environ, {"MAURI_BIN": __file__}, clear=False):
            self.assertEqual(mauri(), str(Path(__file__).resolve()))

    def test_normalize_route_input_defaults(self):
        self.assertEqual(normalize_route_input({}), {"x": 0, "z": 0, "interact": False, "restart": False})
        self.assertEqual(
            normalize_route_input({"x": 1, "interact": True}),
            {"x": 1, "z": 0, "interact": True, "restart": False},
        )

    def test_normalize_route_steps_rejects_walk_and_input(self):
        steps = [{"ticks": 1, "walk": {"actor": "a", "path": []}, "input": {"x": 0}}]
        with self.assertRaises(ValueError):
            normalize_route_steps(steps)


if __name__ == "__main__":
    unittest.main()