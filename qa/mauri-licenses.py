#!/usr/bin/env python3
"""Collect third-party license notices for packaging the mauri binary.

Usage:
  python qa/mauri-licenses.py <output-dir> [--target <rust-target>]

Reads `cargo metadata --offline --locked` for tools/mauri/Cargo.toml, walks the
resolved non-dev dependency graph, and writes reproducible THIRD_PARTY.txt plus
dependencies.json. Missing on-disk license texts are listed for human review.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
MANIFEST = ENGINE / "tools" / "mauri" / "Cargo.toml"
ROOT_PACKAGE = "mauri"
CRATES_IO_MARKERS = (
    "crates.io-index",
    "index.crates.io",
)
NOTICE_PREFIXES = (
    "license",
    "licence",
    "unlicense",
    "notice",
    "copying",
    "copyright",
)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_crates_io(source: str | None) -> bool:
    if not source:
        return False
    return any(marker in source for marker in CRATES_IO_MARKERS)


def crates_io_url(name: str, version: str, source: str | None) -> str | None:
    if not is_crates_io(source):
        return None
    return f"https://crates.io/crates/{name}/{version}"


def cargo_metadata(manifest: Path, target: str | None = None) -> dict:
    command = [
        "cargo",
        "metadata",
        "--format-version",
        "1",
        "--offline",
        "--locked",
        "--manifest-path",
        str(manifest),
    ]
    if target:
        command.extend(["--filter-platform", target])
    raw = subprocess.check_output(command, cwd=ENGINE)
    return json.loads(raw)


def resolved_dependencies(metadata: dict, root_name: str = ROOT_PACKAGE) -> list[dict]:
    packages = {package["id"]: package for package in metadata["packages"]}
    nodes = {node["id"]: node for node in metadata["resolve"]["nodes"]}
    pending = [
        package["id"]
        for package in packages.values()
        if package["name"] == root_name and not package["source"]
    ]
    if len(pending) != 1:
        raise ValueError(f"Cannot resolve root package {root_name!r} from metadata")
    seen: set[str] = set()
    found: dict[str, dict] = {}
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        package = packages[key]
        if package["source"]:
            found[key] = package
        for edge in nodes.get(key, {}).get("deps", []):
            if any(kind["kind"] != "dev" for kind in edge["dep_kinds"]):
                pending.append(edge["pkg"])
    return sorted(found.values(), key=lambda package: (package["name"], package["version"]))


def is_symlink_stub(data: bytes) -> bool:
    return data.strip().startswith(b"../") and len(data) < 200


def notice_name(name: str, declared: str | None, relative: str) -> bool:
    lower = name.lower()
    if declared and relative == declared.replace("\\", "/"):
        return True
    return lower.startswith(NOTICE_PREFIXES)


def collect_notices(package: dict) -> list[tuple[str, bytes]]:
    base = Path(package["manifest_path"]).parent
    declared = package.get("license_file") or None
    notices: list[tuple[str, bytes]] = []
    for root, _dirs, files in os.walk(base):
        for name in files:
            path = Path(root, name)
            relative = path.relative_to(base).as_posix()
            if not notice_name(name, declared, relative):
                continue
            data = path.read_bytes()
            if is_symlink_stub(data):
                continue
            notices.append((relative, data))
    # Some monorepos ship their license only at the root. Use a local copy
    # exclusively for the revision recorded by Cargo in the extracted crate.
    vcs = base / ".cargo_vcs_info.json"
    if not notices and vcs.is_file():
        rev = json.loads(vcs.read_text(encoding="utf8"))["git"]["sha1"]
        extra = Path(__file__).resolve().parents[1] / "tools/mauri/licenses"
        for url in (extra / "sources.txt").read_text(encoding="utf8").splitlines():
            if f"/{rev}/" in url:
                repo = url.split("/")[-3]
                notices.append((url, (extra / f"{repo}-LICENSE").read_bytes()))
    notices.sort(key=lambda item: item[0])
    return notices


def package_record(package: dict) -> dict:
    notices = collect_notices(package)
    files = [{"file": name, "sha256": digest(data)} for name, data in notices]
    missing = len(files) == 0
    record = {
        "name": package["name"],
        "version": package["version"],
        "license": package.get("license"),
        "notices": files,
        "missing_license_files": missing,
    }
    url = crates_io_url(package["name"], package["version"], package.get("source"))
    if url:
        record["source"] = url
    return record


def build_records(packages: list[dict]) -> list[dict]:
    return sorted((package_record(package) for package in packages), key=lambda r: (r["name"],r["version"]))


def missing_packages(records: list[dict]) -> list[str]:
    return [
        f"{record['name']}@{record['version']}"
        for record in records
        if record["missing_license_files"]
    ]


def render_third_party(records: list[dict], notice_texts: dict[str, bytes]) -> str:
    lines = [
        "Third-party dependency licenses for mauri.",
        "Generated by qa/mauri-licenses.py. Sorted by crate name and version.",
        "Review entries marked missing_license_files before distribution.",
        "",
    ]
    for record in records:
        header = f"{record['name']} {record['version']}"
        lines.append("=" * 80)
        lines.append(header)
        lines.append(f"License: {record['license'] or '(unspecified)'}")
        if record.get("source"):
            lines.append(f"Source: {record['source']}")
        lines.append("=" * 80)
        lines.append("")
        if record["missing_license_files"]:
            lines.append("*** missing_license_files: human verification required ***")
            lines.append("")
            continue
        for notice in record["notices"]:
            key = notice["sha256"]
            text = notice_texts[key].decode("utf-8", errors="replace")
            lines.append(f"--- {notice['file']} (sha256:{notice['sha256']}) ---")
            lines.append(text.rstrip("\n"))
            lines.append("")
    absent = missing_packages(records)
    if absent:
        lines.append("=" * 80)
        lines.append("Packages with absent license files (human verification):")
        for item in absent:
            lines.append(f"- {item}")
        lines.append("")
    return "\n".join(lines)


def notice_text_map(packages: list[dict]) -> dict[str, bytes]:
    texts: dict[str, bytes] = {}
    for package in packages:
        for _name, data in collect_notices(package):
            texts[digest(data)] = data
    return texts


def public_dependencies_json(records: list[dict]) -> dict:
    return {
        "packages": records,
        "missing_license_files": missing_packages(records),
    }


def assert_public_payload(payload: dict) -> None:
    blob = json.dumps(payload, ensure_ascii=False)
    if re.search(r'[/\\\\](?:Users|home|var|private|tmp)[/\\\\]', blob, re.I):
        raise ValueError("Public license payload must not embed absolute paths")
    for record in payload["packages"]:
        for key in record:
            if key.endswith("_path") or key in {"manifest_path", "id"}:
                raise ValueError(f"Private metadata key leaked: {key}")


def write_outputs(out_dir: Path, packages: list[dict]) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    records = build_records(packages)
    texts = notice_text_map(packages)
    payload = public_dependencies_json(records)
    assert_public_payload(payload)
    dependencies = out_dir / "dependencies.json"
    third_party = out_dir / "THIRD_PARTY.txt"
    dependencies.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    third_party.write_text(
        render_third_party(records, texts),
        encoding="utf-8",
        newline="\n",
    )
    return {
        "packages": len(records),
        "missing_license_files": payload["missing_license_files"],
        "dependencies": dependencies.name,
        "third_party": third_party.name,
    }


def collect_from_metadata(metadata: dict) -> list[dict]:
    return resolved_dependencies(metadata)


def run(out_dir: Path, target: str | None = None) -> dict:
    metadata = cargo_metadata(MANIFEST, target=target)
    packages = collect_from_metadata(metadata)
    return write_outputs(out_dir, packages)


def _fixture_crate(root: Path, name: str, version: str, *, license_text: bytes | None,
                   license_expr: str = "MIT", source: str | None = None,
                   license_file: str | None = None) -> dict:
    crate = root / f"{name}-{version}"
    crate.mkdir(parents=True)
    (crate / "Cargo.toml").write_text(
        f'[package]\nname = "{name}"\nversion = "{version}"\n',
        encoding="utf-8",
    )
    if license_text is not None:
        filename = license_file or "LICENSE"
        (crate / filename).write_bytes(license_text)
    package = {
        "id": f"{name} {version} ({source or 'path+file:///fixture'})",
        "name": name,
        "version": version,
        "license": license_expr,
        "license_file": license_file,
        "source": source,
        "manifest_path": str(crate / "Cargo.toml"),
    }
    return package


class LicenseHelperTests(unittest.TestCase):
    def test_crates_io_url_and_sorting(self):
        source = "registry+https://github.com/rust-lang/crates.io-index"
        self.assertEqual(
            crates_io_url("anyhow", "1.0.105", source),
            "https://crates.io/crates/anyhow/1.0.105",
        )
        self.assertIsNone(crates_io_url("local", "0.1.0", None))

    def test_write_outputs_tempdir(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            registry = "registry+https://github.com/rust-lang/crates.io-index"
            alpha = _fixture_crate(
                root,
                "alpha",
                "1.0.0",
                license_text=b"ALPHA LICENSE\n",
                source=registry,
            )
            beta = _fixture_crate(
                root,
                "beta",
                "2.0.0",
                license_text=None,
                license_expr="Apache-2.0",
                source=registry,
            )
            gamma = _fixture_crate(
                root,
                "gamma",
                "0.3.0",
                license_text=b"NOTICE TEXT\n",
                license_expr="MIT",
                source="git+https://example.invalid/gamma.git#abcdef",
                license_file="NOTICE",
            )
            out = root / "out"
            summary = write_outputs(out, [beta, gamma, alpha])
            payload = json.loads((out / "dependencies.json").read_text(encoding="utf-8"))
            names = [item["name"] for item in payload["packages"]]
            self.assertEqual(names, ["alpha", "beta", "gamma"])
            self.assertEqual(payload["missing_license_files"], ["beta@2.0.0"])
            self.assertEqual(payload["packages"][0]["source"], "https://crates.io/crates/alpha/1.0.0")
            self.assertNotIn("source", payload["packages"][2])
            self.assertEqual(payload["packages"][0]["notices"][0]["file"], "LICENSE")
            self.assertEqual(payload["packages"][2]["notices"][0]["file"], "NOTICE")
            text = (out / "THIRD_PARTY.txt").read_text(encoding="utf-8")
            self.assertIn("alpha 1.0.0", text)
            self.assertIn("ALPHA LICENSE", text)
            self.assertIn("missing_license_files: human verification required", text)
            self.assertIn("- beta@2.0.0", text)
            self.assertNotIn(str(root), text)
            self.assertNotIn(str(root), json.dumps(payload))
            self.assertEqual(summary["packages"], 3)
            self.assertEqual(summary["missing_license_files"], ["beta@2.0.0"])

    def test_skips_symlink_stub_and_private_keys(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            registry = "registry+https://github.com/rust-lang/crates.io-index"
            package = _fixture_crate(
                root,
                "stubbed",
                "0.1.0",
                license_text=b"../LICENSE\n",
                source=registry,
            )
            (Path(package["manifest_path"]).parent / "COPYING").write_bytes(b"real copying text\n")
            records = build_records([package])
            self.assertEqual([item["file"] for item in records[0]["notices"]], ["COPYING"])
            payload = public_dependencies_json(records)
            assert_public_payload(payload)

    def test_resolve_skips_dev_and_root(self):
        root_id = "mauri 0.1.0 (path+file:///tools/mauri)"
        dep_id = "anyhow 1.0.0 (registry+https://github.com/rust-lang/crates.io-index)"
        dev_id = "tempfile 3.0.0 (registry+https://github.com/rust-lang/crates.io-index)"
        metadata = {
            "packages": [
                {
                    "id": root_id,
                    "name": "mauri",
                    "version": "0.1.0",
                    "license": "MIT",
                    "license_file": None,
                    "source": None,
                    "manifest_path": "/ignored/mauri/Cargo.toml",
                },
                {
                    "id": dep_id,
                    "name": "anyhow",
                    "version": "1.0.0",
                    "license": "MIT OR Apache-2.0",
                    "license_file": None,
                    "source": "registry+https://github.com/rust-lang/crates.io-index",
                    "manifest_path": "/ignored/anyhow/Cargo.toml",
                },
                {
                    "id": dev_id,
                    "name": "tempfile",
                    "version": "3.0.0",
                    "license": "MIT OR Apache-2.0",
                    "license_file": None,
                    "source": "registry+https://github.com/rust-lang/crates.io-index",
                    "manifest_path": "/ignored/tempfile/Cargo.toml",
                },
            ],
            "resolve": {
                "nodes": [
                    {
                        "id": root_id,
                        "deps": [
                            {
                                "name": "anyhow",
                                "pkg": dep_id,
                                "dep_kinds": [{"kind": None, "target": None}],
                            },
                            {
                                "name": "tempfile",
                                "pkg": dev_id,
                                "dep_kinds": [{"kind": "dev", "target": None}],
                            },
                        ],
                    },
                    {"id": dep_id, "deps": []},
                    {"id": dev_id, "deps": []},
                ]
            },
        }
        packages = resolved_dependencies(metadata)
        self.assertEqual([package["name"] for package in packages], ["anyhow"])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "output_dir",
        nargs="?",
        type=Path,
        help="directory for THIRD_PARTY.txt and dependencies.json",
    )
    parser.add_argument(
        "--target",
        help="optional rustc target triple passed to cargo metadata --filter-platform",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="run tempfile-backed unit tests and exit",
    )
    args = parser.parse_args(argv)
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(LicenseHelperTests)
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        return 0 if result.wasSuccessful() else 1
    if args.output_dir is None:
        parser.error("output_dir is required unless --self-test is set")
    summary = run(args.output_dir, target=args.target)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
