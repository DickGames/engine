// Run in each SDK checkout with the same browser/device. The argument is an optional JSON report path.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { newProject, buildProject, serve } from "./project.mjs";

const root = await mkdtemp(join(tmpdir(), "sdk-frame-preparation-"));
const count = 10_000;
const warmup = 20;
const measured = 80;
let browser, server;
try {
  await newProject(root);
  const entities = Array.from({ length: count }, (_, i) => ({
    id: "item-" + i, position: [(i % 100) - 50, 0, Math.floor(i / 100) - 50],
    scale: [.5, .5, .5],
  }));
  const scene = { version: 1, camera: { eye: [0,120,0.01], target: [0,0,0], ortho_height: 120 }, entities };
  await writeFile(join(root, "scene.json"), JSON.stringify(scene));
  await writeFile(join(root, "src/logic.rs"), `use engine_core::{Contact, GameLogic, Input, World};
#[derive(Default)] pub struct Blank;
impl GameLogic for Blank {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        if input.x != 0. { w.set_position("item-5050", [input.x, 0., 0.]); }
    }
}`);
  await buildProject(root);
  server = await serve(join(root, "dist"));
  browser = await chromium.launch({
    channel: "chrome", executablePath: process.env.CHROME_PATH,
    args: ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"],
  });
  const results = [];
  for (const renderer of ["webgpu", "webgl2"]) {
    const page = await browser.newPage({viewport:{width:640,height:360},deviceScaleFactor:1});
    // Use high-resolution clocks on loopback, including for sub-millisecond encode samples.
    await page.route("**/?*", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: {
        ...response.headers(), "cross-origin-opener-policy":"same-origin", "cross-origin-embedder-policy":"require-corp",
      }});
    });
    await page.goto(server.url + "/?paused&profileFrames&renderer=" + renderer);
    await page.waitForFunction(() => window.engine || window.engineError);
    assert.equal(await page.evaluate(() => window.engineError), undefined);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    const backend = await page.evaluate(() => engine.backend());
    assert.equal(backend, renderer === "webgpu" ? "BrowserWebGpu" : "Gl");
    for (const moving of [false, true]) {
      const sample = await page.evaluate(async ({ warmup, measured, moving }) => {
        const rows = [];
        let last;
        for (let i = 0; i < warmup + measured; i++) {
          await new Promise(requestAnimationFrame);
          engine.step(1 / 60, { x: moving ? (i % 2 ? 1 : -1) : 0 });
          last = engine.stats();
          if (last.framePoseUpdates !== Number(moving) || last.frameEntityUpdates !== 0)
            throw Error("Unexpected frame delta: " + JSON.stringify(last));
          if (last.frameEntitiesExamined != null &&
              (last.frameFullScan || last.frameEntitiesExamined !== Number(moving))) {
            throw Error("Unexpected full scan or dirty entity count: " + JSON.stringify(last));
          }
          if (i >= warmup) rows.push(last.frameCpuMs);
        }
        const phases = {};
        for (const phase of Object.keys(rows[0])) {
          const values = rows.map(row => row[phase]).sort((a,b) => a-b);
          const at = p => values[Math.ceil(p * values.length)-1];
          phases[phase] = { median: at(.5), p95: at(.95) };
        }
        return { phases, packetBytes: last.framePacketBytes, entitiesExamined: last.frameEntitiesExamined,
          fullScan: last.frameFullScan, visible: last.graphics.visibleInstances };
      }, { warmup, measured, moving });
      assert.equal(sample.visible, count);
      results.push({ backend, moving, ...sample });
    }
    await page.close();
  }
  const report = { browser: browser.version(), platform: process.platform, arch: process.arch,
    entities: count, warmup, samplesPerScenario: measured, viewport:[640,360], results };
  const json = JSON.stringify(report, null, 2) + "\n";
  if (process.argv[2]) await writeFile(process.argv[2], json);
  process.stdout.write(json);
} finally {
  await browser?.close();
  await server?.stop();
  await rm(root, {recursive:true,force:true});
}
