// Create a standalone game using the public Rust SDK, build it and run two levels.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { newProject, buildProject, serve } from "./project.mjs";

const root = await mkdtemp(join(tmpdir(), "sdk-core-contract-"));
let server, browser;
try {
  await newProject(root);
  await mkdir(join(root, "scenes"), { recursive: true });
  await writeFile(join(root, "components.schema.json"), JSON.stringify({ pickup: { type: "boolean" } }));
  for (const [file, points] of [["scene.json", 3], ["scenes/second.json", 7]]) {
    await writeFile(join(root, file), JSON.stringify({
      version: 1,
      resources: { points: { version: 1, data: points } },
      entities: [{ id: "coin", components: { pickup: true } }],
    }));
  }
  await writeFile(join(root, "src/logic.rs"), `use engine_core::{Component, Contact, Entity, GameLogic, Input, SignalReader, World};
#[derive(Default)]
pub struct Blank { rewards: Option<SignalReader<i32>> }
impl GameLogic for Blank {
    fn start(&mut self, world: &mut World) { self.rewards = Some(world.subscribe()); }
    fn pre_physics(&mut self, w: &mut World, _: Input) { w.hud.message = "pre".into(); }
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        assert_eq!(w.hud.message, "pre");
        w.hud.message.push_str("/update");
        let reward: i32 = w.read_signals(self.rewards.as_mut().unwrap()).iter().sum();
        w.hud.score += reward;
        if input.interact && w.query(&[Component::Custom("pickup")]).count() == 1 {
            let points: i32 = w.read_resource("points", 1).unwrap();
            w.emit_signal(points);
            assert!(w.remove("coin"));
            w.spawn(Entity::new("receipt")).unwrap();
        }
    }
    fn post_update(&mut self, w: &mut World, _: Input, _: &[Contact]) { w.hud.message.push_str("/post"); }
}`);
  await buildProject(root);
  server = await serve(join(root, "dist"));
  browser = await chromium.launch({channel: "chrome", executablePath: process.env.CHROME_PATH,
    args: ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"]});
  for (const [query, backend] of [["webgpu", "BrowserWebGpu"], ["webgl2", "Gl"]]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(server.url + "/?paused&profileFrames&renderer=" + query);
    await page.waitForFunction(() => window.engine || window.engineError);
    assert.equal(await page.evaluate(() => window.engineError), undefined);
    const levels = await page.evaluate(async () => {
      const game = window.engine;
      const results = [];
      for (const next of [null, "scenes/second.json"]) {
        if (next) await game.changeScene(next);
        const first = game.step(1 / 60, { interact: true });
        const nextTick = game.step(1 / 60, {});
        const idle = game.stats();
        results.push({ backend: game.backend(), scoreAtPickup: first.hud.score, score: nextTick.hud.score,
          order: nextTick.hud.message, ids: nextTick.entities.map(e => e.id), examined: idle.frameEntitiesExamined });
      }
      return results;
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(levels, [3, 7].map(score => ({ backend, scoreAtPickup: 0, score,
      order:"pre/update/post", ids:["receipt"], examined:0 })));
    console.log(backend, levels.map(level => level.score));
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.stop();
  await rm(root, {recursive:true, force:true});
}
