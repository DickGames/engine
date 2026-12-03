// Build an independent game, move its camera, delay an asset transfer and check the actual GPU output.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { newProject, buildProject, serve } from "./project.mjs";
import { importAsset } from "./assets.mjs";
import { gridModel } from "./test-model.mjs";
import { exists } from "./files.mjs";

const root = await mkdtemp(join(tmpdir(), "sdk-lod-"));
let browser, server;
try {
  await newProject(root);
  const source = join(root, "grid.gltf");
  await writeFile(source, JSON.stringify(gridModel(12)));
  const cooked = await importAsset(root, source, "grid", { lod: 0.25 });
  const object = {
    id: "grid",
    shape: "mesh",
    asset: cooked.asset,
    color: [0.2, 1, 0.4, 1],
    lod: { asset: cooked.lodAsset, distance: 10, hysteresis: 0.1 },
  };
  const scene = {
    version: 1,
    camera: { eye: [0, 12, 0.0001], target: [0, 0, 0], ortho_height: 1.8 },
    entities: [object],
  };
  await writeFile(join(root, "scene.json"), JSON.stringify(scene));
  await mkdir(join(root, "scenes"), { recursive: true });
  await writeFile(
    join(root, "scenes/empty.json"),
    JSON.stringify({ ...scene, entities: [] }),
  );
  const shared = {
    ...object,
    asset: "../" + object.asset,
    lod: { ...object.lod, asset: "../" + object.lod.asset },
  };
  await writeFile(
    join(root, "scenes/shared.json"),
    JSON.stringify({
      ...scene,
      entities: [shared, { ...shared, id: "second", position: [0, 7, 0] }],
    }),
  );
  await writeFile(
    join(root, "src/logic.rs"),
    `use engine_core::{Contact,GameLogic,Input,World};
#[derive(Default)] pub struct Blank;
impl GameLogic for Blank {
    fn fixed_update(&mut self,w:&mut World,input:Input,_:&[Contact]){
        w.camera.eye[1] = (w.camera.eye[1] + input.x).clamp(2.,20.);
    }
}`,
  );
  await writeFile(join(root, "scenes/screen.json"), JSON.stringify({
    ...scene, entities: [{ ...shared, lod: { ...shared.lod, screen: { diameter: 1, pixels: 100 } } }],
  }));
  await buildProject(root);
  server = await serve(join(root, "dist"));
  const paths = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    chromium.executablePath(),
  ];
  let executablePath;
  for (const candidate of paths)
    if (candidate && (await exists(candidate))) {
      executablePath = candidate;
      break;
    }
  browser = await chromium.launch({
    executablePath,
    headless: true,
    ignoreDefaultArgs: ["--enable-unsafe-swiftshader"],
  });
  const results = [];
  for (const renderer of ["webgl2", "webgpu"]) {
    const page = await browser.newPage({
      viewport: { width: 480, height: 320 },
      deviceScaleFactor: 1,
    });
    const requests = [],
      errors = [];
    page.on("request", (r) => {
      if (r.url().endsWith(".glb")) requests.push(new URL(r.url()).pathname);
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.url + "/?paused&renderer=" + renderer);
    await page.waitForFunction(() => window.engine || window.engineError);
    assert.equal(await page.evaluate(() => window.engineError), undefined);
    const sample = () =>
      page.evaluate(async () => {
        const e = window.engine,
          stats = e.stats(),
          blob = await e.capture();
        const bitmap = await createImageBitmap(blob),
          ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
            "2d",
          );
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const cx = ctx.canvas.width / 2,
          cy = ctx.canvas.height / 2;
        return {
          eye: e.state().camera.eye[1],
          resident: stats.loadedAssets,
          pending: stats.pendingAssets,
          low: stats.lowDetailInstances,
          installs: stats.assetInstalls,
          evictions: stats.assetEvictions,
          triangles: stats.graphics.triangles,
          geometryBytes: stats.graphics.vertexBytes + stats.graphics.indexBytes,
          models: Object.values(e.resourceStats().models),
          inputBytes: stats.graphics.assetInputBytesTotal,
          installedBytes: stats.graphics.assetGeometryTextureBytesTotal,
          pixels: {
            centre: [...ctx.getImageData(cx, cy, 1, 1).data],
            outside: [...ctx.getImageData(8, cy, 1, 1).data],
          },
        };
      });
    const move = (x, n) =>
      page.evaluate(
        ({ x, n }) => {
          for (let i = 0; i < n; i++) window.engine.step(1 / 60, { x });
        },
        { x, n },
      );
    const far = await sample();
    assert.equal(far.low, 1);
    assert.equal(far.models.length, 1);
    assert.equal(far.models[0].vertexBytes + far.models[0].indexBytes, far.geometryBytes);
    assert(far.installedBytes >= far.geometryBytes && far.inputBytes > 0);
    assert.equal(far.triangles, cooked.metrics.lod.triangles);
    assert.deepEqual(requests, ["/assets/grid.lod1.glb"]);
    assert.notDeepEqual(far.pixels.centre, far.pixels.outside);
    await move(-1, 2);
    const bandFromFar = await sample();
    assert.equal(bandFromFar.low, 1);
    assert.equal(bandFromFar.installs, 1);
    // Hold the high-detail fetch to verify the previously installed mesh stays visible.
    let release, started;
    const pause = new Promise((resolve) => {
      release = resolve;
    });
    const seen = new Promise((resolve) => {
      started = resolve;
    });
    await page.route(
      "**/assets/grid.glb",
      async (route) => {
        started();
        await pause;
        await route.continue();
      },
      { times: 1 },
    );
    await move(-1, 2);
    await seen;
    const loading = await sample();
    assert.equal(loading.pending, 1);
    assert.equal(loading.resident, 1);
    assert.deepEqual(loading.pixels, far.pixels);
    release();
    await page.waitForFunction(
      () =>
        !window.engine.stats().pendingAssets &&
        window.engine.stats().lowDetailInstances === 0,
    );
    const near = await sample();
    assert.equal(near.triangles, cooked.metrics.after.triangles);
    assert(near.inputBytes > far.inputBytes && near.installedBytes > far.installedBytes);
    assert.equal(near.resident, 1);
    assert.equal(near.evictions, 1);
    assert.ok(near.geometryBytes > far.geometryBytes);
    assert.deepEqual(near.pixels, far.pixels);
    await move(1, 2);
    const bandFromNear = await sample();
    assert.equal(bandFromNear.low, 0);
    assert.equal(bandFromNear.installs, 2);
    await move(1, 2);
    await page.waitForFunction(
      () => window.engine.stats().lowDetailInstances === 1,
    );
    const again = await sample();
    assert.equal(again.geometryBytes, far.geometryBytes);
    assert.equal(again.resident, 1);
    assert.equal(again.installs, 3);
    assert.equal(again.evictions, 2);
    await page.evaluate(() => window.engine.changeScene("scenes/shared.json"));
    const sharing = await sample();
    assert.equal(sharing.low, 1);
    assert.equal(sharing.resident, 2);
    assert.equal(sharing.triangles, far.triangles + near.triangles);
    await page.evaluate(() => window.engine.changeScene("screen.json"));
    assert.equal((await sample()).low, 0);
    await page.setViewportSize({width: 480, height: 120});
    await page.waitForFunction(() => window.engine.stats().lowDetailInstances === 1);
    await page.evaluate(() => window.engine.setLodMode("full"));
    await page.waitForFunction(() => window.engine.stats().lowDetailInstances === 0);
    await page.evaluate(() => window.engine.setLodMode("auto"));
    await page.waitForFunction(() => window.engine.stats().lowDetailInstances === 1);
    await page.setViewportSize({width: 480, height: 320});
    await page.waitForFunction(() => window.engine.stats().lowDetailInstances === 0);
    await page.evaluate(() => window.engine.changeScene("empty.json"));
    assert.equal((await sample()).resident, 0);
    await page.route(
      "**/assets/grid.lod1.glb",
      (route) => route.fulfill({ status: 200, body: "broken asset" }),
      { times: 1 },
    );
    await page.evaluate(() => window.engine.changeScene("../scene.json"));
    const recovered = await sample();
    assert.equal(recovered.resident, 1);
    assert.equal(recovered.low, 0);
    assert.equal(recovered.triangles, near.triangles);
    assert.deepEqual(recovered.pixels, far.pixels);
    assert.equal(await page.evaluate(() => window.engineError), undefined);
    const backend = await page.evaluate(() => window.engine.backend());
    assert.equal(backend, renderer === "webgpu" ? "BrowserWebGpu" : "Gl");
    assert.deepEqual(errors, []);
    results.push({
      backend,
      far,
      bandFromFar,
      loading,
      near,
      bandFromNear,
      again,
      sharing,
      recovered,
      requests,
    });
    await page.close();
  }
  const report =
    JSON.stringify(
      {
        browser: browser.version(),
        source: "12×12 indexed plane; orthographic camera, static silhouette",
        results,
      },
      null,
      2,
    ) + "\n";
  if (process.argv[2]) await writeFile(process.argv[2], report);
  else process.stdout.write(report);
} finally {
  await browser?.close();
  await server?.stop();
  await rm(root, { recursive: true, force: true });
}
