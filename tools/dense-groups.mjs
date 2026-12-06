// Compare the same far geometry at several spatial batching granularities.
import { NodeIO } from "@gltf-transform/core";
import { chromium } from "playwright-core";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeFacade } from "./city-fixture.mjs";
import { bakeGroups } from "./district-groups.mjs";
import { serveRoots } from "../qa/http.mjs";
const [dist, out, backend = "webgl2"] = process.argv.slice(2);
if (!out || !["webgl2", "webgpu"].includes(backend))
  throw Error("Pass viewer directory, output JSON and backend");
const root = await mkdtemp(join(tmpdir(), "dense-groups-"));
const objects = join(root, "districts/objects"),
  io = new NodeIO();
const hash = (b) => createHash("sha256").update(b).digest("hex");
async function store(bytes) {
  const key = hash(bytes) + ".glb";
  await writeFile(join(objects, key), bytes);
  return key;
}
let browser, site;
try {
  await mkdir(objects, { recursive: true });
  await mkdir(join(root, "assets"));
  const entities = [];
  for (let i = 0; i < 64; i++) {
    await makeFacade(root, i, true);
    const doc = await io.read(join(root, "assets/shop" + i + ".glb")),
      r = doc.getRoot();
    // One common material set. Encode the facade variation in vertex colours.
    for (const m of r.listMaterials()) m.setBaseColorTexture(null);
    for (const t of r.listTextures()) t.dispose();
    for (const p of r.listMeshes()[0].listPrimitives()) {
      const data = new Float32Array(3 * p.getAttribute("POSITION").getCount());
      for (let j = 0; j < data.length; j += 3)
        data.set([0.45 + i / 128, 0.65 + (i % 5) * 0.06, 0.8], j);
      p.setAttribute(
        "COLOR_0",
        doc
          .createAccessor()
          .setType("VEC3")
          .setArray(data)
          .setBuffer(r.listBuffers()[0]),
      );
    }
    entities.push({
      id: "shop" + i,
      asset: await store(await io.writeBinary(doc)),
      components: { hlod: true },
      position: [1.5 + (i % 8) * 3, 0, 1.5 + Math.floor(i / 8) * 3],
    });
  }
  const variants = [{ width: 1, entities }];
  for (const width of [2, 4, 8]) {
    const groups = await bakeGroups(
      root,
      root,
      entities,
      { cellSize: 3 * width, distance: 10, maxMembers: 64 },
      store,
    );
    if (groups.length !== 64 / (width * width))
      throw Error("Unexpected group count " + groups.length);
    variants.push({
      width,
      entities: groups.map((g) => ({ ...g.members[0], asset: g.asset })),
    });
  }
  site = await serveRoots({ pkg: dist, objects }, undefined, (_, res, url) => {
    if (url.pathname !== "/") return false;
    res.setHeader("Content-Type", "text/html");
    res.end('<canvas width="640" height="480"></canvas>');
    return true;
  });
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + site.port);
  const report = await page.evaluate(
    async ({ backend, variants }) => {
      const { default: init, Viewer } = await import("/pkg/game_viewer.js");
      await init();
      const canvas = document.querySelector("canvas"),
        v = await Viewer.create(canvas, backend === "webgl2");
      if (v.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
        throw Error("Wrong renderer");
      for (const { entities } of variants)
        for (const e of entities) {
          const response = await fetch("/objects/" + e.asset);
          v.install_glb(e.asset, new Uint8Array(await response.arrayBuffer()));
        }
      const ctx = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true });
      ctx.canvas.width = 640;
      ctx.canvas.height = 480;
      const samples = [];
      for (const height of [40, 10, 5])
        for (let i = 0; i < (height === 40 ? 1 : 16); i++) {
          const x = height === 40 ? 12 : 3 + (i % 4) * 6,
            z = height === 40 ? 12 : 3 + Math.floor(i / 4) * 6;
          const camera = {
            eye: [x, 40, z + 18],
            target: [x, 2, z],
            ortho_height: height,
          };
          let reference;
          for (const { width, entities } of variants) {
            v.render(
              JSON.stringify({
                camera,
                lighting: { shadows: false },
                entities,
              }),
              0,
            );
            const stats = JSON.parse(v.stats());
            ctx.drawImage(canvas, 0, 0);
            const pixels = ctx.getImageData(0, 0, 640, 480).data;
            reference ??= pixels;
            let changed = 0,
              nonblank = 0;
            for (let j = 0; j < pixels.length; j += 4) {
              if (
                Math.abs(pixels[j] - pixels[0]) +
                  Math.abs(pixels[j + 1] - pixels[1]) +
                  Math.abs(pixels[j + 2] - pixels[2]) >
                3
              )
                nonblank++;
              if (
                Math.max(
                  Math.abs(pixels[j] - reference[j]),
                  Math.abs(pixels[j + 1] - reference[j + 1]),
                  Math.abs(pixels[j + 2] - reference[j + 2]),
                ) > 3
              )
                changed++;
            }
            if (!nonblank || !stats.drawCalls || !stats.triangles)
              throw Error("Empty view");
            samples.push({
              height,
              x,
              z,
              width,
              draws: stats.drawCalls,
              triangles: stats.triangles,
              changed,
            });
          }
        }
      v.free();
      return { backend, browser: navigator.userAgent, samples };
    },
    { backend, variants },
  );
  report.viewer = hash(await readFile(join(dist, "game_viewer_bg.wasm")));
  report.fixture = hash(JSON.stringify(variants));
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(
    backend,
    report.samples.length,
    Math.max(...report.samples.map((s) => s.changed)),
  );
} finally {
  await browser?.close();
  site?.server.close();
  await rm(root, { recursive: true, force: true });
}
