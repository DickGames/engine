"""Compare paired crowd-bench runs. Requires Pillow and the original PNGs."""
import json
import argparse
from pathlib import Path
from PIL import Image, ImageChops

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("root",type=Path)
parser.add_argument("baseline",type=Path,nargs="?")
parser.add_argument("--count",type=int,choices=(1,10,30,60,100))
args = parser.parse_args()
root, baseline = args.root, args.baseline
results = []
for backend in ("webgl2", "webgpu"):
    for count in ([args.count] if args.count else (1, 10, 30, 60, 100)):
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
            if len(a["samples"]) < 2 or len(b["visibility"]["partPixels"]) != 2*count:
                raise ValueError(("Incomplete samples", names))
            for i, (one, two) in enumerate(zip(a["samples"], b["samples"], strict=True)):
                for key in ("sampled", "reused", "shadowed", "triangles"):
                    factor = 1 if key == "triangles" else 2
                    if two[key] != factor * one[key]:
                        raise ValueError((names, i, key, one[key], two[key]))
            if baseline:
                old=json.loads((baseline/(names[1]+".json")).read_text())
                for key in ("model","runner","/lower.glb","/upper.glb","/appearance-pool.mjs"):
                    if old["inputs"][key]!=b["inputs"][key]:
                        raise ValueError(("Fixture changed",key))
                for before,after,whole in zip(old["samples"],b["samples"],a["samples"],strict=True):
                    if any(before[k]!=after[k] for k in ("sampled","reused","shadowed","triangles","draws")):
                        raise ValueError(("Submission changed",names))
                    if after["paletteBytes"]!=whole["paletteBytes"] or before["paletteBytes"]!=2*after["paletteBytes"]:
                        raise ValueError(("Unexpected palette transfer",names))
                models=b["resources"]["models"]
                if sum(models[k]["frame"]["paletteReuses"] for k in ("lower","upper"))!=count:
                    raise ValueError(("Missing shared palettes",names))
                old_image=Image.open(baseline/(names[1]+".png")).convert("RGB")
                new_image=Image.open(root/(names[1]+".png")).convert("RGB")
                if ImageChops.difference(old_image,new_image).getbbox():
                    raise ValueError(("Palette reuse changed final pixels",names))
            images = [Image.open(root / (n + ".png")).convert("RGB") for n in names]
            delta = ImageChops.difference(*images)
            channels = delta.split()
            peak = ImageChops.lighter(channels[0], ImageChops.lighter(*channels[1:]))
            if peak.getextrema()[1] > 3:
                raise ValueError(("Split geometry changed final pixels", names))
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
