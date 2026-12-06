// Compare a source GLB and its packed version on the same renderer.
// The camera assumes an upright human about two metres tall.
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { serveRoots } from "./http.mjs";
const { chromium } = createRequire(
  new URL("../tools/package.json", import.meta.url),
)("playwright-core");
const [dist, source, packed, out, backend = "webgl2"] = process.argv.slice(2);
if (!out || !["webgl2", "webgpu"].includes(backend))
  throw Error(
    "Pass viewer dist, source GLB, packed GLB, output JSON and backend",
  );
const files = [await readFile(source), await readFile(packed)];
const clips = files.map(
  (b) =>
    JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12))).animations?.map(
      (a) => a.name,
    ) || [],
);
if (JSON.stringify(clips[0]) !== JSON.stringify(clips[1]))
  throw Error("Animation list changed");
const site = await serveRoots({ pkg: dist }, undefined, (_, res, url) => {
  if (url.pathname === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end('<canvas width="640" height="480"></canvas>');
    return true;
  }
  const i = ["/original.glb", "/packed.glb"].indexOf(url.pathname);
  if (i < 0) return false;
  res.end(files[i]);
  return true;
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + site.port);
  const report = await page.evaluate(
    async ({ clips, backend }) => {
      const { default: init, Viewer } = await import("/pkg/game_viewer.js");
      await init();
      const canvas = document.querySelector("canvas"),
        viewer = await Viewer.create(canvas, backend === "webgl2");
      if (viewer.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
        throw Error("Backend unavailable");
      const names = ["original", "packed"];
      for (const name of names)
        viewer.install_glb(
          name,
          new Uint8Array(
            await (await fetch("/" + name + ".glb")).arrayBuffer(),
          ),
        );
      const ctx = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true });
      ctx.canvas.width = 640;
      ctx.canvas.height = 480;
      function render(asset, clip, time, count, side, shadows = true) {
        const cols = Math.ceil(Math.sqrt(count));
        const entities = Array.from({ length: count }, (_, i) => ({
          id: "p" + i,
          asset,
          position: [
            ((i % cols) - (cols - 1) / 2) * 1.4,
            0,
            -Math.floor(i / cols) * 2.6,
          ],
          animation_layers: clip
            ? [{ clip, time: time + i * 0.13, weight: 1, looping: true }]
            : [],
        }));
        const z = -(cols - 1) * 1.3;
        viewer.render(
          JSON.stringify({
            entities,
            lighting: { shadows },
            camera: {
              eye: side ? [4, 2, z + 2] : [0, 1 + cols * 2, z + cols * 4],
              target: [0, 1, z],
              ortho_height: count === 1 ? 2.7 : cols * 2.1,
            },
          }),
          time,
        );
        return JSON.parse(viewer.stats());
      }
      function pixels() {
        ctx.drawImage(canvas, 0, 0);
        return ctx.getImageData(0, 0, 640, 480).data;
      }
      const comparisons = [];
      for (const clip of [null, ...clips])
        for (const time of clip ? [0.14, 0.61, 1.13] : [0])
          for (const side of [false, true])
            for (const shadows of [false, true]) {
              const a = render(names[0], clip, time, 1, side, shadows),
                before = pixels();
              const b = render(names[1], clip, time, 1, side, shadows),
                after = pixels();
              if (!a.triangles || a.triangles !== b.triangles)
                throw Error("Geometry mismatch");
              let changed = 0,
                peak = 0;
              for (let i = 0; i < before.length; i += 4) {
                const delta = Math.max(
                  ...[0, 1, 2].map((j) =>
                    Math.abs(before[i + j] - after[i + j]),
                  ),
                );
                peak = Math.max(peak, delta);
                if (delta > 3) changed++;
              }
              if (
                !before.some((v, i) => v !== before[i % 4]) ||
                !after.some((v, i) => v !== after[i % 4])
              )
                throw Error("Blank render");
              comparisons.push({ clip, time, side, shadows, changed, peak });
            }
      const groups = [];
      for (const count of [1, 10, 30, 60, 100])
        for (const asset of names) {
          const times = [];
          let stats;
          for (let i = 0; i < 75; i++) {
            await new Promise(requestAnimationFrame);
            if (document.hidden) throw Error("Hidden page");
            const start = performance.now();
            stats = render(asset, clips[0], i / 60, count, false);
            if (i >= 15) times.push(performance.now() - start);
          }
          times.sort((a, b) => a - b);
          groups.push({
            count,
            asset,
            draws: stats.drawCalls,
            triangles: stats.triangles,
            paletteBytes: stats.paletteUploadBytes,
            submitP95: times[56],
          });
        }
      if (document.hidden) throw Error("Hidden page");
      viewer.free();
      return { browser: navigator.userAgent, backend, comparisons, groups };
    },
    { clips: clips[0], backend },
  );
  report.viewerSha256 = createHash("sha256")
    .update(await readFile(dist + "/game_viewer_bg.wasm"))
    .digest("hex");
  report.sha256 = files.map((b) =>
    createHash("sha256").update(b).digest("hex"),
  );
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(
    backend,
    report.comparisons.length,
    Math.max(...report.comparisons.map((x) => x.changed)),
    report.groups.map((x) => x.draws),
  );
} finally {
  await browser?.close();
  site.server.close();
}
