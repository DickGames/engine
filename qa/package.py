#!/usr/bin/env python3
"""Create release archives for the SDK and its standalone browser games."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from mauri_binary import mauri

SDK = Path(__file__).resolve().parents[1]
FALLBACK = SDK / "qa/package-licenses"
CACHE_DIRS = {".git", ".engine-cache", ".godot", "node_modules", "target", "dist",
              "__pycache__", ".edit-lock", "Library", "Logs", "Temp", "UserSettings", "obj"}
ROOT_DIRS = {".github", "adapters", "crates", "docs", "examples", "qa", "tools", "web"}
TARGET = "wasm32-unknown-unknown"
DEMOS = ("puzzle", "arcade", "relay", "switchpost")
GAMES = ("blank", *DEMOS)


def run(*args):
    return subprocess.check_output([str(a) for a in args], cwd=SDK)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source_files():
    for directory, dirs, files in os.walk(SDK):
        here = Path(directory)
        dirs[:] = [d for d in dirs if d not in CACHE_DIRS and not d.endswith(".edit-lock") and
                   (here != SDK or d in ROOT_DIRS)]
        for name in files:
            if name in {".DS_Store", ".edit-lock"} or name.endswith((".pyc", ".tmp")):
                continue
            if here == SDK and name not in {".gitignore", "Cargo.toml", "Cargo.lock", "LICENSE", "rust-toolchain.toml"} and not name.endswith(".md"):
                continue
            path = here / name
            if path.is_symlink():
                raise ValueError(f"Unregistered symlink in SDK sources: {path}")
            yield "engine-sdk/" + path.relative_to(SDK).as_posix(), (path.read_bytes(), os.access(path, os.X_OK))


def resolved(manifest, package):
    metadata = json.loads(run("cargo", "+stable", "metadata", "--format-version", "1",
                              "--filter-platform", TARGET, "--locked", "--manifest-path", manifest))
    packages = {p["id"]: p for p in metadata["packages"]}
    nodes = {n["id"]: n for n in metadata["resolve"]["nodes"]}
    pending = [p["id"] for p in packages.values() if p["name"] == package and not p["source"]]
    if len(pending) != 1:
        raise ValueError(f"Cannot resolve {package} from {manifest}")
    seen = set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        if packages[key]["source"]:
            yield key, packages[key]
        for edge in nodes[key]["deps"]:
            if any(kind["kind"] != "dev" for kind in edge["dep_kinds"]):
                pending.append(edge["pkg"])


def notice_files(package):
    base = Path(package["manifest_path"]).parent
    # Crate archives may encode repo-level license symlinks as short text paths.
    # Only keep actual texts. Exact upstream copies for these crates are pinned.
    for root, _, files in os.walk(base):
        for name in files:
            lower = name.lower()
            path = Path(root, name)
            declared = package["license_file"]
            if not (lower.startswith(("license", "licence", "unlicense", "notice", "copying", "copyright", "authors", "acknowledg"))
                    or (declared and path == base / declared)):
                continue
            data = path.read_bytes()
            if data.strip().startswith(b"../") and len(data) < 200:
                continue
            yield path.relative_to(base).as_posix(), data


def notices(project, package_name=None, sdk=SDK):
    packages = dict(resolved(sdk / "Cargo.toml", "engine-viewer"))
    packages.update(resolved(project / "Cargo.toml", package_name or project.name + "-game"))
    fallback_sources = json.loads((FALLBACK / "sources.json").read_bytes())
    entries, index = {}, []
    for p in sorted(packages.values(), key=lambda p: (p["name"], p["version"])):
        key = p["name"] + "@" + p["version"]
        files = list(notice_files(p))
        for item in fallback_sources.get(key, []):
            data = (FALLBACK / (item["sha256"] + ".txt")).read_bytes()
            if digest(data) != item["sha256"]:
                raise ValueError(f"Changed upstream license text for {key}")
            files.append((item["url"], data))
        if not any(len(data) >= 300 for _, data in files):
            raise ValueError(f"No complete license text for {key}; review the crate and add a version-pinned upstream fallback")
        items = []
        for origin, data in sorted(files):
            path = "licenses/texts/" + digest(data) + ".txt"
            entries[path] = (data, False)
            items.append({"source": origin, "path": path})
        index.append({"name": p["name"], "version": p["version"], "license": p["license"],
                      "repository": p["repository"], "authors": p["authors"], "notices": items})
    rust = Path(run("rustc", "+stable", "--print", "sysroot").decode().strip()) / "share/doc/rust"
    for file in [rust / "COPYRIGHT-library.html", *sorted((rust / "licenses").glob("*.txt"))]:
        entries["licenses/rust/" + file.relative_to(rust).as_posix()] = (file.read_bytes(), False)
    entries["licenses/index.json"] = ((json.dumps(index, indent=2, ensure_ascii=False) + "\n").encode(), False)
    entries["LICENSE.engine-sdk.txt"] = ((sdk / "LICENSE").read_bytes(), False)
    entries["THIRD-PARTY-NOTICES.txt"] = ((
        "Engine SDK and example game source, assets, and browser host: see LICENSE.engine-sdk.txt.\n"
        "Rust (" + run("rustc", "+stable", "--version").decode().strip() +
        ") standard library and bundled dependencies: licenses/rust/COPYRIGHT-library.html.\n"
        "Wasm dependencies for game logic and renderer (including their build/proc-macro dependencies), "
        "with upstream notices and complete license texts: licenses/index.json and licenses/texts/.\n"
        "wasm-bindgen generates the JavaScript wrappers for both Wasm modules. "
        "Installed authoring tools run locally; the browser loads only files in this archive.\n").encode(), False)
    return entries


def game_files(game):
    project = SDK / "examples" / game
    return web_entries(project, notices(project))


def web_entries(project, entries, sdk=SDK):
    current = os.environ.get("CARGO_ENCODED_RUSTFLAGS")
    flags = current.split("\x1f") if current else os.environ.get("RUSTFLAGS", "").split()
    # Normalize embedded panic locations. Cargo can still derive function
    # ordering from path-dependent crate IDs; --build-root fixes the physical path.
    cargo_home = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    flags += [f"--remap-path-prefix={sdk}=/engine-sdk", f"--remap-path-prefix={cargo_home}=/cargo"]
    if not project.is_relative_to(sdk):
        flags.append(f"--remap-path-prefix={project}=/game")
    if os.environ.get("CARGO_TARGET_DIR"):
        flags.append(f"--remap-path-prefix={Path(os.environ['CARGO_TARGET_DIR']).resolve()}=/cargo-target")
    env = {
        **os.environ,
        "CARGO_ENCODED_RUSTFLAGS": "\x1f".join(flags),
        "MAURI_SDK": str(sdk),
    }
    subprocess.run([mauri(sdk), "build", str(project)], check=True, cwd=sdk, env=env)
    dist = project / "dist"
    for path in sorted(dist.rglob("*")):
        if not path.is_file() or path.name in {".engine-export", ".DS_Store"}:
            continue
        name = path.relative_to(dist).as_posix()
        if name in entries or path.is_symlink():
            raise ValueError(f"Unexpected or colliding export file: {name}")
        entries[name] = (path.read_bytes(), False)
    return entries


def archive(out, name, entries):
    out.mkdir(parents=True, exist_ok=True)
    target = out / name
    with tempfile.NamedTemporaryFile(dir=out, delete=False) as f:
        tmp = Path(f.name)
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for path, (data, executable) in sorted(entries.items()):
                info = zipfile.ZipInfo(path, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (0o100755 if executable else 0o100644) << 16
                z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        checksum = digest(tmp.read_bytes())
        tmp.chmod(0o644)
        os.replace(tmp, target)
        (out / (name + ".sha256")).write_text(f"{checksum}  {name}\n")
        print(f"{checksum}  {target}")
    finally:
        tmp.unlink(missing_ok=True)


def build_mauri(checkout, env):
    subprocess.run(
        [
            "cargo",
            "+stable",
            "build",
            "--locked",
            "--release",
            "--manifest-path",
            "tools/mauri/Cargo.toml",
        ],
        cwd=checkout,
        check=True,
        env=env,
    )
    name = "mauri.exe" if os.name == "nt" else "mauri"
    binary = checkout / "tools" / "mauri" / "target" / "release" / name
    if not binary.is_file():
        raise FileNotFoundError(f"release mauri missing after build: {binary}")
    return binary


def build_at_fixed_path(parent, kind, out):
    parent = parent.resolve()
    if parent == SDK or SDK in parent.parents:
        raise ValueError("Choose a build root outside the SDK source tree")
    parent.mkdir(parents=True, exist_ok=True)
    checkout = parent / "engine-sdk-release-work"
    checkout.mkdir()  # Exclusive reservation. Never overwrite existing directories.
    try:
        for name, (data, executable) in source_files():
            dest = checkout / Path(name).relative_to("engine-sdk")
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            dest.chmod(0o755 if executable else 0o644)
        env = {**os.environ, "MAURI_SDK": str(checkout)}
        env["MAURI_BIN"] = str(build_mauri(checkout, env))
        subprocess.run(
            [sys.executable, str(checkout / "qa/package.py"), kind, "--out", str(out.resolve())],
            cwd=checkout,
            check=True,
            env=env,
        )
    finally:
        shutil.rmtree(checkout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("source", *GAMES, "all"), help="all builds SDK source and all demo games")
    parser.add_argument("--out", type=Path, default=SDK / "dist/release")
    parser.add_argument("--build-root", type=Path, help="stage and rebuild web archives at a fixed external path for reproducible Rust crate IDs")
    args = parser.parse_args()
    if args.build_root and args.kind != "source":
        build_at_fixed_path(args.build_root, args.kind, args.out)
        return
    if args.kind in ("source", "all"):
        archive(args.out, "engine-sdk-source.zip", dict(source_files()))
    if args.kind != "source":
        os.environ["PATH"] = str(Path.home() / ".cargo/bin") + os.pathsep + os.environ["PATH"]
        os.environ["MAURI_SDK"] = str(SDK)
        for game in (DEMOS if args.kind == "all" else (args.kind,)):
            archive(args.out, "engine-sdk-" + game + "-web.zip", game_files(game))


if __name__ == "__main__":
    main()
