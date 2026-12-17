#!/usr/bin/env python3
"""Accept tools/mauri/catalog.json against Rust mauri tools + MCP error parity.

Usage: python qa/mauri-catalog.py /path/to/mauri

Compares catalog names/required/properties/enums to `mauri tools` and MCP
tools/list. Probes each tool with invalid args via `mauri call` and stdio MCP
inside an isolated temp project (empty PATH; no Cargo/chrome). Prints compact
JSON with separate `schemas` and `operations` discrepancy lists. Exit 1 on any.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
CATALOG_PATH = ENGINE / "tools" / "mauri" / "catalog.json"
INVALID_KEY = "__mauri_catalog_invalid__"
TIMEOUT = 30


def load_catalog():
    rows = json.loads(CATALOG_PATH.read_text(encoding="utf8"))
    out = {}
    for row in rows:
        name, _desc, props = row[0], row[1], row[2]
        required = list(row[3]) if len(row) > 3 else []
        out[name] = {"properties": props, "required": required}
    return out


def tool_index(tools):
    out = {}
    for tool in tools:
        name = tool["name"]
        schema = tool.get("inputSchema") or {}
        props = schema.get("properties") or {}
        required = list(schema.get("required") or [])
        out[name] = {"properties": props, "required": required, "raw": tool}
    return out


def enums_of(props):
    return {
        key: list(spec["enum"])
        for key, spec in props.items()
        if isinstance(spec, dict) and "enum" in spec
    }


def property_keys(props):
    return sorted(props.keys())


def isolate_env(home: Path):
    env = {
        key: os.environ[key]
        for key in ("SystemRoot", "WINDIR", "TMPDIR", "TMP", "TEMP")
        if key in os.environ
    }
    env.update(
        PATH="",
        HOME=str(home),
        USERPROFILE=str(home),
        TMPDIR=str(home / "tmp"),
        TMP=str(home / "tmp"),
        TEMP=str(home / "tmp"),
    )
    (home / "tmp").mkdir(parents=True, exist_ok=True)
    return env


def run_capture(binary, args, env, cwd, timeout=TIMEOUT):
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


def compact_error(text: str) -> str:
    text = (text or "").strip()
    text = re.sub(r"^Error:\s*", "", text)
    text = re.sub(r"\n\s*Caused by:\s*(?:0:\s*)?", ": ", text)
    text = re.sub(r"\n\s*\d+:\s*", ": ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def invalid_args(entry):
    required = entry["required"]
    props = entry["properties"]
    if required:
        return {}
    for key, spec in props.items():
        if isinstance(spec, dict) and "enum" in spec:
            return {key: "__not_in_enum__"}
    return {INVALID_KEY: True}


def schema_discrepancies(catalog, tools, mcp):
    issues = []
    catalog_names = set(catalog)
    tools_names = set(tools)
    mcp_names = set(mcp)

    for name in sorted(catalog_names - tools_names):
        issues.append({"kind": "name", "name": name, "onlyIn": "catalog", "vs": "tools"})
    for name in sorted(tools_names - catalog_names):
        issues.append({"kind": "name", "name": name, "onlyIn": "tools", "vs": "catalog"})
    for name in sorted(catalog_names - mcp_names):
        issues.append({"kind": "name", "name": name, "onlyIn": "catalog", "vs": "mcp"})
    for name in sorted(mcp_names - catalog_names):
        issues.append({"kind": "name", "name": name, "onlyIn": "mcp", "vs": "catalog"})
    for name in sorted(tools_names - mcp_names):
        issues.append({"kind": "name", "name": name, "onlyIn": "tools", "vs": "mcp"})
    for name in sorted(mcp_names - tools_names):
        issues.append({"kind": "name", "name": name, "onlyIn": "mcp", "vs": "tools"})

    for name in sorted(catalog_names & tools_names & mcp_names):
        c, t, m = catalog[name], tools[name], mcp[name]
        if c["required"] != t["required"] or c["required"] != m["required"] or t["required"] != m["required"]:
            issues.append(
                {
                    "kind": "required",
                    "name": name,
                    "catalog": c["required"],
                    "tools": t["required"],
                    "mcp": m["required"],
                }
            )
        ck, tk, mk = property_keys(c["properties"]), property_keys(t["properties"]), property_keys(m["properties"])
        if ck != tk or ck != mk or tk != mk:
            issues.append(
                {
                    "kind": "properties",
                    "name": name,
                    "catalog": ck,
                    "tools": tk,
                    "mcp": mk,
                }
            )
        ce, te, me = enums_of(c["properties"]), enums_of(t["properties"]), enums_of(m["properties"])
        keys = sorted(set(ce) | set(te) | set(me))
        for key in keys:
            cv, tv, mv = ce.get(key), te.get(key), me.get(key)
            if cv != tv or cv != mv or tv != mv:
                issues.append(
                    {
                        "kind": "enum",
                        "name": name,
                        "property": key,
                        "catalog": cv,
                        "tools": tv,
                        "mcp": mv,
                    }
                )
    return issues


class Mcp:
    def __init__(self, binary, project, env, cwd):
        self.proc = subprocess.Popen(
            [str(binary), "mcp", str(project)],
            env=env,
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf8",
        )
        self.seq = 0
        self.request(
            "initialize",
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "mauri-catalog", "version": "1"},
            },
        )
        self.notify("notifications/initialized", {})

    def notify(self, method, params):
        msg = {"jsonrpc": "2.0", "method": method, "params": params}
        print(json.dumps(msg, separators=(",", ":")), file=self.proc.stdin, flush=True)

    def request(self, method, params):
        self.seq += 1
        msg = {
            "jsonrpc": "2.0",
            "id": self.seq,
            "method": method,
            "params": params,
        }
        print(json.dumps(msg, separators=(",", ":")), file=self.proc.stdin, flush=True)
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read() if self.proc.stderr else ""
            raise RuntimeError(f"mcp EOF on {method}: {err}")
        reply = json.loads(line)
        if reply.get("id") != self.seq:
            raise RuntimeError(f"mcp id mismatch: {reply}")
        if "error" in reply:
            raise RuntimeError(f"mcp error on {method}: {reply['error']}")
        return reply["result"]

    def tools_list(self):
        return self.request("tools/list", {})["tools"]

    def call_result(self, name, arguments):
        return self.request("tools/call", {"name": name, "arguments": arguments})

    def close(self):
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
            self.proc.wait(timeout=10)
        except Exception:
            self.proc.kill()
            self.proc.wait(timeout=5)


def call_error(binary, env, cwd, project, name, args):
    result = run_capture(
        binary,
        ["call", name, str(project), json.dumps(args, separators=(",", ":"))],
        env,
        cwd,
    )
    if result.returncode == 0:
        return {"ok": True, "error": None, "stdout": result.stdout.strip()}
    return {
        "ok": False,
        "error": compact_error(result.stderr) or compact_error(result.stdout),
    }


def mcp_error(session, name, args):
    result = session.call_result(name, args)
    if result.get("isError"):
        text = ""
        content = result.get("content") or []
        if content and isinstance(content[0], dict):
            text = content[0].get("text") or ""
        return {"ok": False, "error": compact_error(text)}
    return {"ok": True, "error": None, "result": result}


def operation_discrepancies(binary, env, cwd, project, names, catalog, live):
    issues = []
    session = Mcp(binary, project, env, cwd)
    try:
        for name in names:
            entry = live.get(name) or catalog.get(name)
            if entry is None:
                continue
            args = invalid_args(entry)
            cli = call_error(binary, env, cwd, project, name, args)
            mcp = mcp_error(session, name, args)
            if cli.get("ok") and mcp.get("ok"):
                issues.append(
                    {
                        "name": name,
                        "args": args,
                        "call": "ok",
                        "mcp": "ok",
                        "reason": "expected error",
                    }
                )
                continue
            if cli.get("ok") != mcp.get("ok") or (not cli.get("ok") and not mcp.get("ok") and cli.get("error") != mcp.get("error")):
                issues.append(
                    {
                        "name": name,
                        "args": args,
                        "call": cli.get("error") if not cli.get("ok") else "ok",
                        "mcp": mcp.get("error") if not mcp.get("ok") else "ok",
                    }
                )
    finally:
        session.close()
    return issues


def probe(mauri: Path):
    catalog = load_catalog()
    with tempfile.TemporaryDirectory(prefix="mauri-catalog-") as tmp:
        root = Path(tmp)
        if root.resolve() == ENGINE.resolve() or ENGINE.resolve() in root.resolve().parents:
            raise RuntimeError("temp project resolved inside engine checkout")
        binary = root / mauri.name
        shutil.copy2(mauri, binary)
        if os.name != "nt":
            binary.chmod(binary.stat().st_mode | 0o111)
        env = isolate_env(root)
        project = root / "project"
        project.mkdir()
        # Marker so we can detect accidental writes escaping the temp tree.
        marker = root / ".probe-root"
        marker.write_text("mauri-catalog\n", encoding="utf8")

        tools_out = run_capture(binary, ["tools"], env, root)
        if tools_out.returncode != 0:
            raise RuntimeError(
                f"mauri tools failed: {compact_error(tools_out.stderr) or tools_out.stdout}"
            )
        tools_list = json.loads(tools_out.stdout)
        tools = tool_index(tools_list)

        session = Mcp(binary, project, env, root)
        try:
            mcp_list = session.tools_list()
        finally:
            session.close()
        mcp = tool_index(mcp_list)

        schemas = schema_discrepancies(catalog, tools, mcp)
        # Prefer live schema (tools) for crafting invalid args when present.
        live = {name: tools.get(name) or catalog[name] for name in sorted(set(catalog) | set(tools) | set(mcp))}
        names = sorted(set(tools) | set(mcp) | set(catalog))
        operations = operation_discrepancies(binary, env, cwd=root, project=project, names=names, catalog=catalog, live=live)

        if not marker.is_file():
            raise RuntimeError("probe marker missing; temp root disturbed")
        if project.resolve() == ENGINE.resolve() or ENGINE.resolve() in project.resolve().parents:
            raise RuntimeError("refusing to use engine checkout as project")

        return {
            "schemas": schemas,
            "operations": operations,
            "tested": {
                "schemas": {
                    "catalog": len(catalog),
                    "tools": len(tools),
                    "mcp": len(mcp),
                },
                "operations": len(names),
            },
        }


def main(argv):
    if len(argv) != 2:
        print("usage: python qa/mauri-catalog.py /path/to/mauri", file=sys.stderr)
        return 2
    mauri = Path(argv[1]).resolve(strict=True)
    report = probe(mauri)
    ok = not report["schemas"] and not report["operations"]
    out = {
        "ok": ok,
        "schemas": report["schemas"],
        "operations": report["operations"],
        "tested": report["tested"],
    }
    print(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
