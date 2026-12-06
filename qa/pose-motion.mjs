import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serveRoots } from "./http.mjs";
const { chromium } = createRequire(
  new URL("../tools/package.json", import.meta.url),
)("playwright-core");
const [dist, out, backend] = process.argv.slice(2);
if (!["webgl2", "webgpu"].includes(backend))
  throw Error("Pass viewer dist, report path and backend");
const assets = fileURLToPath(
  new URL("../examples/switchpost/assets/", import.meta.url),
);
const site = await serveRoots(
  { pkg: dist, assets },
  undefined,
  (_, res, url) => {
    if (url.pathname !== "/") return false;
    res.setHeader("Content-Type", "text/html");
    res.end('<canvas width="320" height="320"></canvas>');
    return true;
  },
);
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + site.port);
  const result = await page.evaluate(async (backend) => {
    const { default: init, Viewer } = await import("/pkg/game_viewer.js");
    await init();
    const canvas = document.querySelector("canvas"),
      ctx = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true });
    ctx.canvas.width = ctx.canvas.height = 320;
    const bytes = new Uint8Array(
      await (await fetch("/assets/surveyor.glb")).arrayBuffer(),
    );
    const runs = [];
    for (const mode of ["full", "hold", "smooth"]) {
      const v = await Viewer.create(canvas, backend === "webgl2");
      if (v.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
        throw Error("Backend unavailable");
      v.install_glb("model", bytes);
      v.set_crowd(
        JSON.stringify({ actor: mode === "full" }),
        1,
        2,
        0.1,
        24,
        10,
        false,
      );
      v.set_pose_smoothing(mode === "smooth");
      const layer = { clip: "Wave", time: 0, weight: 1, looping: true };
      const frame = {
        camera: { eye: [0, 1, 6], target: [0, 0.65, 0], ortho_height: 1.8 },
        lighting: { shadows: false },
        entities: [
          {
            id: "actor",
            asset: "model",
            position: [0, 0, 0],
            animation_layers: [layer],
          },
        ],
      };
      let previous,
        uploads = 0,
        sampled = 0,
        cache = 0;
      const changes = [];
      for (let i = 0; i <= 210; i++) {
        layer.time = i / 60;
        v.render(JSON.stringify(frame), layer.time);
        ctx.drawImage(canvas, 0, 0);
        const image = ctx.getImageData(0, 0, 320, 320).data;
        if (i > 30) {
          const stats = JSON.parse(v.stats());
          uploads += stats.paletteUploadBytes;
          sampled += stats.sampledActors;
          cache = stats.poseCacheBytes;
          let changed = 0;
          for (let p = 0; p < image.length; p += 4)
            if (
              Math.max(
                Math.abs(image[p] - previous[p]),
                Math.abs(image[p + 1] - previous[p + 1]),
                Math.abs(image[p + 2] - previous[p + 2]),
              ) > 3
            )
              changed++;
          changes.push(changed);
        }
        previous = image;
      }
      runs.push({
        mode,
        sampled,
        uploads,
        cache,
        unchanged: changes.filter((x) => !x).length,
        p95: [...changes].sort((a, b) => a - b)[170],
        changes,
      });
      v.free();
    }
    return { backend, browser: navigator.userAgent, runs };
  }, backend);
  const [full, hold, smooth] = result.runs;
  if (
    full.sampled !== 180 ||
    hold.sampled !== smooth.sampled ||
    smooth.unchanged >= hold.unchanged ||
    !smooth.p95
  )
    throw Error(
      "Motion control failed " +
        JSON.stringify(result.runs.map(({ changes, ...r }) => r)),
    );
  result.viewer = createHash("sha256")
    .update(await readFile(join(dist, "game_viewer_bg.wasm")))
    .digest("hex");
  await writeFile(out, JSON.stringify(result, null, 2) + "\n");
  console.log(result.runs.map(({ changes, ...r }) => r));
} finally {
  await browser?.close();
  site.server.close();
}
