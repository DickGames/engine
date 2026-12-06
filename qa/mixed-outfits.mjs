// Three pairs of approved, visually equivalent variants. No private paths in reports.
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { serveRoots } from "./http.mjs";
const { chromium } = createRequire(
  new URL("../tools/package.json", import.meta.url),
)("playwright-core");
const [dist, out, backend, ...paths] = process.argv.slice(2);
if (paths.length !== 6 || !["webgl2", "webgpu"].includes(backend))
  throw Error(
    "Pass viewer directory, output, backend and three rigid/packed GLB pairs",
  );
const files = new Map();
for (const [i, path] of paths.entries())
  files.set(
    "/" + Math.floor(i / 2) + (i % 2 ? "packed" : "rigid") + ".glb",
    await readFile(path),
  );
for (const [name, path] of [
  ["plan", "../web/outfit-plan.mjs"],
  ["stream", "../web/resource-stream.mjs"],
  ["transition", "./outfit-transition.mjs"],
  ["runner", "./crowd-runner.mjs"],
])
  files.set(
    "/" + name + ".mjs",
    await readFile(new URL(path, import.meta.url)),
  );
const site = await serveRoots({ pkg: dist }, undefined, (_, res, url) => {
  if (url.pathname === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end('<canvas width="960" height="540"></canvas>');
    return true;
  }
  if (!files.has(url.pathname)) return false;
  res.setHeader(
    "Content-Type",
    url.pathname.endsWith("mjs") ? "text/javascript" : "model/gltf-binary",
  );
  res.end(files.get(url.pathname));
  return true;
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + site.port);
  const result = await page.evaluate(async (backend) => {
    const { default: init, Viewer } = await import("/pkg/game_viewer.js");
    const { planOutfits } = await import("/plan.mjs");
    const { auditVisibility, summarize } = await import("/runner.mjs");
    await init();
    const canvas = document.querySelector("canvas"),
      viewer = await Viewer.create(canvas, backend === "webgl2");
    if (viewer.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
      throw Error("Unexpected backend");
    const ctx = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    ctx.canvas.width = 960;
    ctx.canvas.height = 540;
    const pixels = () => {
      ctx.drawImage(canvas, 0, 0);
      return ctx.getImageData(0, 0, 960, 540).data;
    };
    function scene(assets) {
      const cols = Math.ceil(Math.sqrt(assets.length)),
        z = -(cols - 1) * 1.8;
      return {
        camera: {
          eye: [0, cols * 7 + 1, z + cols * 5],
          target: [0, 1, z],
          ortho_height: cols * 3.6,
        },
        lighting: { shadows: true },
        entities: assets.map((asset, i) => ({
          asset,
          id: "p" + i,
          position: [
            ((i % cols) - (cols - 1) / 2) * 2,
            0,
            -Math.floor(i / cols) * 3.6,
          ],
          color: [1, 1, 1, 1],
          animation_layers: [
            { clip: "Walk", time: i * 0.13, weight: 1, looping: true },
          ],
        })),
      };
    }
    const costs = [];
    for (let i = 0; i < 3; i++) {
      const cost = { id: String(i) };
      for (const variant of ["rigid", "packed"]) {
        const key = i + variant;
        viewer.install_glb(
          key,
          new Uint8Array(await (await fetch("/" + key + ".glb")).arrayBuffer()),
        );
        viewer.render(JSON.stringify(scene([key])), 0);
        const f = JSON.parse(viewer.resource_stats()).models[key].frame;
        cost[variant] = { forward: f.forward.draws, shadow: f.shadow.draws };
      }
      costs.push(cost);
    }
    const runs = [];
    for (const counts of [
      [8, 1, 1],
      [28, 1, 1],
      [45, 10, 5],
      [80, 19, 1],
      [34, 33, 33],
    ]) {
      const plan = planOutfits(
        costs.map((c, i) => ({ ...c, forward: counts[i], shadow: counts[i] })),
      );
      let reference, triangles;
      for (const mode of ["rigid", "packed", "mixed"]) {
        const f = scene(
          counts.flatMap((n, i) =>
            Array(n).fill(
              i + (mode === "mixed" ? plan.choices[i].variant : mode),
            ),
          ),
        );
        let stats, previous;
        const intervals = [],
          submit = [];
        for (let k = -20; k < 90; k++) {
          const now = await new Promise(requestAnimationFrame);
          if (document.hidden) throw Error("Hidden page");
          f.entities.forEach(
            (e, i) => (e.animation_layers[0].time = (k + 20) / 60 + i * 0.13),
          );
          const data = JSON.stringify(f),
            start = performance.now();
          viewer.render(data, (k + 20) / 60);
          if (k >= 0) {
            intervals.push(now - previous);
            submit.push(performance.now() - start);
          }
          previous = now;
        }
        stats = JSON.parse(viewer.stats());
        // Read synchronously after a fresh render, before compositor discard.
        viewer.render(JSON.stringify(f), 109 / 60);
        const image = pixels();
        reference ??= image;
        triangles ??= stats.triangles;
        let changed = 0;
        for (let i = 0; i < image.length; i += 4)
          if (
            Math.max(
              Math.abs(image[i] - reference[i]),
              Math.abs(image[i + 1] - reference[i + 1]),
              Math.abs(image[i + 2] - reference[i + 2]),
            ) > 3
          )
            changed++;
        const visibility = auditVisibility(canvas, viewer, f, 109 / 60);
        if (
          visibility.visible !== f.entities.length ||
          stats.triangles !== triangles ||
          (mode === "mixed" && stats.drawCalls !== plan.draws)
        )
          throw Error(
            JSON.stringify({
              counts,
              mode,
              visible: visibility.visible,
              triangles,
              actual: stats.triangles,
              draws: stats.drawCalls,
              plan,
            }),
          );
        runs.push({
          counts,
          mode,
          visible: visibility.visible,
          changed,
          draws: stats.drawCalls,
          triangles,
          paletteBytes: stats.paletteUploadBytes,
          interval: summarize(intervals),
          submit: summarize(submit),
          plan: mode === "mixed" ? plan : undefined,
        });
      }
    }
    const {transition}=await import("/transition.mjs");
    const switches=await transition({viewer,canvas,costs,scene,planOutfits,auditVisibility});
    viewer.free();
    return { backend, browser: navigator.userAgent, costs, runs, switches };
  }, backend);
  files.set("viewer", await readFile(join(dist, "game_viewer_bg.wasm")));
  result.inputs = Object.fromEntries(
    [...files].map(([name, b]) => [
      name,
      createHash("sha256").update(b).digest("hex"),
    ]),
  );
  await writeFile(out, JSON.stringify(result, null, 2) + "\n");
  console.log(
    backend,
    result.runs.map((r) => r.draws),
  );
} finally {
  await browser?.close();
  site.server.close();
}
