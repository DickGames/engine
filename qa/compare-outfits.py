"""Compare paired crowd-bench runs. Requires Pillow and the original PNGs."""
import json
import sys
from pathlib import Path
from PIL import Image, ImageChops

root = Path(sys.argv[1])
results = []
for backend in ("webgl2", "webgpu"):
    for count in (1, 10, 30, 60, 100):
        for policy in ("full", "cadence", "cadence-and-shadows"):
            names = [f"{backend}{suffix}-{count}-{policy}" for suffix in ("", "-split")]
            a, b = [json.loads((root / (n + ".json")).read_text()) for n in names]
            for key in ("backend", "browser", "resolution", "count", "policy", "warmup"):
                if a[key] != b[key]:
                    raise ValueError((names, key))
            if any(a["inputs"][k] != b["inputs"][k] for k in ("viewer", "model", "runner")):
                raise ValueError("Mixed builds")
            if any(r["hidden"] or r["visibility"]["visible"] != count for r in (a, b)):
                raise ValueError(("Incomplete visibility", names))
            for i, (one, two) in enumerate(zip(a["samples"], b["samples"], strict=True)):
                for key in ("sampled", "reused", "shadowed", "triangles"):
                    factor = 1 if key == "triangles" else 2
                    if two[key] != factor * one[key]:
                        raise ValueError((names, i, key, one[key], two[key]))
            images = [Image.open(root / (n + ".png")).convert("RGB") for n in names]
            delta = ImageChops.difference(*images)
            channels = delta.split()
            peak = ImageChops.lighter(channels[0], ImageChops.lighter(*channels[1:]))
            def pair(fn):
                return [fn(a), fn(b)]
            results.append(dict(backend=backend, count=count, policy=policy,
                inputs=b["inputs"], browser=b["browser"], resolution=b["resolution"],
                samples=len(b["samples"]), changedPixelsAbove3=sum(peak.histogram()[4:]),
                peakDifference=peak.getextrema()[1], intervalP95=pair(lambda r:r["interval"]["p95"]),
                submitP95=pair(lambda r:r["submit"]["p95"]),
                draws=pair(lambda r:r["samples"][-1]["draws"]),
                paletteBytes=pair(lambda r:sum(s["paletteBytes"] for s in r["samples"])),
                residentBytes=[sum(a["resources"]["models"]["surveyor"][k] for k in
                    ("vertexBytes","indexBytes","materialTextureBytes")),b["outfits"]["total"]["residentBytes"]]))
print(json.dumps(results,indent=2))
