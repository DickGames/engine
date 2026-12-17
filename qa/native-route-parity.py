"""Compare fixed-tick route checkpoints and RGB captures from one game revision."""
import json
import math
import os
import sys
from itertools import zip_longest
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mauri_binary import ENGINE, game_route, mauri

sdk = Path(__file__).resolve().parents[1]
game, steps, out = (Path(p).resolve() for p in sys.argv[1:])
out.mkdir(parents=True, exist_ok=True)


def run(renderer):
    env = dict(os.environ)
    env["MAURI_SDK"] = str(sdk)
    return game_route(
        mauri(sdk),
        game,
        steps,
        {"renderer": renderer, "trace": False},
        env=env,
        cwd=ENGINE,
    )


web, native = run("webgl2"), run("native")
web_rev, native_rev = web["revision"], native["revision"]
if web_rev.get("sessionStatus") != "matching":
    raise ValueError("Rebuild the web export")
if web_rev.get("source") != native_rev.get("source"):
    raise ValueError("Rebuild the web export")
if (game / web["replay"]).read_bytes() != (game / native["replay"]).read_bytes():
    raise ValueError("Route changed")

issues = []
distances = []
first = None
for a, b in zip_longest(web.get("walks", []), native.get("walks", [])):
    if not a or not b or (a["index"], a["actor"]) != (b["index"], b["actor"]):
        issues.append("Different walk sequence")
        break
    if (a["reached"], a.get("floorChecks")) != (b["reached"], b.get("floorChecks")):
        issues.append(f"Different progress at step {a['index']}")
    for x, y in zip_longest(a["samples"], b["samples"]):
        distance = math.dist(x["feet"], y["feet"]) if x and y else None
        if distance is not None:
            distances.append(distance)
        if first is None and (
            not x
            or not y
            or x["tick"] != y["tick"]
            or x["waypoint"] != y["waypoint"]
            or distance > 0.001
        ):
            first = dict(step=a["index"], web=x, native=y, distanceMetres=distance)
            issues.append("Waypoint mismatch in index, tick or position beyond 1 mm")

frames = []
for a, b in zip_longest(web["frames"], native["frames"]):
    if not a or not b or a["index"] != b["index"]:
        issues.append("Different capture sequence")
        break
    images = [Image.open(game / f["path"]).convert("RGB") for f in (a, b)]
    for label, image in zip(("web", "native"), images):
        image.save(out / f"{label}-{a['index']}.png")
    if a["tick"] != b["tick"] or images[0].size != images[1].size:
        issues.append(f"Unaligned captures at step {a['index']}")
        continue
    diff = ImageChops.difference(*images)
    means = ImageStat.Stat(diff).mean
    peak = max(v for _, v in diff.getextrema())
    if max(means) > 1:
        issues.append(f"Mean channel discrepancy exceeds 1/255 at step {a['index']}")
    frames.append(dict(index=a["index"], tick=a["tick"], meanAbsoluteRGB=means, peak=peak))
if not web["passed"] or not native["passed"]:
    issues.append("One or both game routes failed")
if web["tick"] != native["tick"]:
    issues.append("Different total tick counts")


def details(r):
    return dict(
        **r["environment"],
        ticks=r["tick"],
        failure=r.get("failure"),
        floorChecks=sum(w.get("floorChecks", 0) for w in r.get("walks", [])),
    )


report = dict(
    source=web_rev.get("source"),
    passed=not issues,
    issues=issues,
    web=details(web),
    native=details(native),
    waypoints=len(distances),
    maxDistanceMetres=max(distances, default=None),
    firstMismatch=first,
    frames=frames,
)
(out / "comparison.json").write_text(json.dumps(report, indent=2) + "\n")
(out / "steps.json").write_bytes((game / web["replay"]).read_bytes())
if issues:
    sys.exit(f"See {out / 'comparison.json'}")