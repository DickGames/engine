#!/usr/bin/env python3
"""M10: package a native mauri binary, verify the archive, and smoke-test the isolated executable.

Usage:
  python qa/mauri-release-check.py <binary>

Runs rustc -vV for the host triple, invokes sibling qa/mauri-package.py, independently
verifies the ZIP digest and executable bytes, extracts only the verified executable into a
temp directory outside the Engine checkout, then runs standalone-release.py, mauri-catalog.py,
and mauri-pairs.py against that copy (siblings clear PATH themselves). Stdlib only; no network
beyond loopback checks inside standalone-release.py. Prints one concise JSON summary on success.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import runpy
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

QA = Path(__file__).resolve().parent
ENGINE = QA.parent
PACKAGE = QA / "mauri-package.py"
STANDALONE = QA / "standalone-release.py"
CATALOG = QA / "mauri-catalog.py"
PAIRS = QA / "mauri-pairs.py"
EXEC_MODE = 0o755


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def rust_host_triple() -> str:
    try:
        output = subprocess.check_output(
            ["rustc", "-vV"],
            text=True,
            encoding="utf-8",
            errors="replace",
        )
    except FileNotFoundError as exc:
        raise RuntimeError("rustc not found on PATH") from exc
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(f"rustc -vV failed with exit {exc.returncode}") from exc
    for line in output.splitlines():
        if line.startswith("host:"):
            triple = line.split(":", 1)[1].strip()
            if triple:
                return triple
    raise RuntimeError("rustc -vV did not report a host triple")


def assert_outside_engine(path: Path) -> None:
    resolved = path.resolve()
    engine = ENGINE.resolve()
    if resolved == engine or engine in resolved.parents:
        raise RuntimeError(f"Refusing to use path inside Engine checkout: {resolved}")


def parse_checksum_line(text: str, archive_name: str) -> str:
    line = text.strip("\n")
    if not line:
        raise ValueError("Checksum file is empty")
    parts = line.split(None, 1)
    if len(parts) != 2:
        raise ValueError(f"Invalid checksum line: {line!r}")
    checksum, name = parts
    if name != archive_name:
        raise ValueError(f"Checksum names {name!r}, expected {archive_name!r}")
    if len(checksum) != 64 or any(ch not in "0123456789abcdef" for ch in checksum):
        raise ValueError(f"Invalid sha256 digest: {checksum!r}")
    return checksum


def verify_archive(
    archive_path: Path,
    checksum_path: Path,
    archive_name: str,
    input_bytes: bytes,
    exe_name: str,
) -> str:
    if not archive_path.is_file():
        raise ValueError(f"Archive missing: {archive_path}")
    if not checksum_path.is_file():
        raise ValueError(f"Checksum missing: {checksum_path}")
    archive_bytes = archive_path.read_bytes()
    computed = digest(archive_bytes)
    recorded = parse_checksum_line(
        checksum_path.read_text(encoding="utf-8"),
        archive_name,
    )
    if computed != recorded:
        raise ValueError("ZIP sha256 does not match .sha256 sidecar")
    with zipfile.ZipFile(archive_path) as archive:
        if archive.testzip() is not None:
            raise ValueError("ZIP CRC verification failed")
        names = archive.namelist()
        if exe_name not in names:
            raise ValueError(f"ZIP missing executable member {exe_name!r}")
        for name in names:
            if "/" in name or "\\" in name or name in {".", ".."}:
                raise ValueError(f"Unexpected ZIP member path: {name!r}")
        exe_bytes = archive.read(exe_name)
    if exe_bytes != input_bytes:
        raise ValueError("Executable bytes in ZIP do not match input binary")
    return computed


def run_sibling(script: Path, executable: Path) -> None:
    subprocess.check_call(
        [sys.executable, str(script), str(executable)],
        cwd=ENGINE,
    )


def release_check(binary: Path) -> dict:
    if not binary.is_file():
        raise ValueError(f"Binary not found: {binary}")
    input_bytes = binary.read_bytes()
    if not input_bytes:
        raise ValueError("Binary is empty")
    host = rust_host_triple()
    package = runpy.run_path(str(PACKAGE))

    with tempfile.TemporaryDirectory(prefix="mauri-release-check-") as folder:
        work = Path(folder).resolve()
        assert_outside_engine(work)
        package_dir = work / "package"
        isolate_dir = work / "isolated"
        package_summary = package["package"](binary.resolve(), host, package_dir)
        archive_name = package_summary["archive"]
        checksum_name = package["checksum_name_for"](host)
        exe_name = package_summary["executable"]
        archive_path = package_dir / archive_name
        checksum_path = package_dir / checksum_name
        sha256 = verify_archive(
            archive_path,
            checksum_path,
            archive_name,
            input_bytes,
            exe_name,
        )
        isolate_dir.mkdir()
        isolated = isolate_dir / exe_name
        with zipfile.ZipFile(archive_path) as archive:
            isolated.write_bytes(archive.read(exe_name))
        if isolated.read_bytes() != input_bytes:
            raise ValueError("Materialized executable differs from input")
        isolated.chmod(EXEC_MODE)
        run_sibling(STANDALONE, isolated)
        run_sibling(CATALOG, isolated)
        run_sibling(PAIRS, isolated)

    return {
        "ok": True,
        "binary": str(binary.resolve()),
        "host": host,
        "archive": archive_name,
        "executable": exe_name,
        "sha256": sha256,
        "binaryBytes": len(input_bytes),
        "packages": package_summary.get("packages"),
        "checks": [
            "package",
            "sha256",
            "zip-bytes",
            "standalone",
            "catalog",
            "pairs",
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path, help="native release mauri executable")
    args = parser.parse_args(argv)
    try:
        summary = release_check(args.binary)
    except (OSError, subprocess.CalledProcessError, ValueError, RuntimeError, zipfile.BadZipFile) as exc:
        print(
            json.dumps({"ok": False, "error": str(exc)}, separators=(",", ":"), ensure_ascii=False),
            file=sys.stderr,
        )
        return 1
    print(json.dumps(summary, separators=(",", ":"), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())