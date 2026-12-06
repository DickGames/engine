"""Check both outcomes of the paired Stairwell replay with deterministic physics."""
import json
from pathlib import Path
import subprocess
import sys

qa = Path(__file__).resolve().parent
fixtures = qa / "results/engine-2026-12-06/native-route"
game, out = map(Path, sys.argv[1:])
for case, blocked in [("wall", True), ("flight", False)]:
    dest = out / ("deterministic-" + case)
    steps = fixtures / ("wall" if blocked else "deterministic-flight") / "steps.json"
    result = subprocess.run([sys.executable, qa / "native-route-parity.py", game, steps, dest])
    if result.returncode != int(blocked):
        sys.exit(f"Unexpected {case} exit code {result.returncode}")
    report = json.loads((dest / "comparison.json").read_text())
    expected = ["One or both game routes failed"] if blocked else []
    if report["issues"] != expected or not report["frames"] or not report["waypoints"]:
        sys.exit(f"Unexpected {case} comparison in {dest}")
    for platform in ("web", "native"):
        run = report[platform]
        if not run["floorChecks"]:
            sys.exit(f"No support checks on {platform}")
        if blocked:
            failure = run["failure"] or {}
            hits = failure.get("sweeps", {}).get("hits", [])
            if failure.get("reason") != "stalled" or not any(h["b"] == "finish-wall" for h in hits):
                sys.exit(f"Missing wall diagnosis on {platform}")
    print(case, report["web"]["ticks"], "ticks, expected outcome on both targets")
