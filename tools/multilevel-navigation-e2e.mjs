// Exercise navigation through the public scene, game and browser player APIs.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { buildProject, newProject, serve } from "./project.mjs";

const root = await mkdtemp(join(tmpdir(), "sdk-floors-"));
const box = (id, position, scale, kind = "fixed") => ({ id, position, scale, body: { kind } });
const guide = {
  id: "guide", position: [0, 0.708, 0], scale: [0.3, 1.4, 0.3],
  body: {kind: "kinematic", character: {
    step_height: 0.23, step_width: 0.09, max_slope_degrees: 38,
    snap_distance: 0.24, move_with_platform: true,
  }},
};
const camera = {eye: [6, 5, 9], target: [1.5, 1.5, 0]};
const floor = y => Array.from({length: 3}, (_, z) => [y, y, y, z === 1 ? y : null]);
const liftScene = {
  version: 1, camera, navigation: {
    origin: [0, 0, -1], cell_size: 1, rows: floor(0), layers: [{rows: floor(3)}],
    links: [{from: [0, 3, 1], to: [1, 3, 1], platform: "elevator/deck"}],
  },
  instances: [{id: "elevator", source: "prefabs/elevator.json", position: [3, 0, 0]}],
  entities: [
    box("ground", [1, -0.1, 0], [3, 0.2, 3]),
    box("balcony", [1, 2.9, 0], [3, 0.2, 3]),
    guide,
  ],
};
const stairHeights = [0, 0, 0.18, 0.36, 0.54, 0.72, 0.9, 0.9];
const flight = test => Array.from({length: 3}, () => stairHeights.map((h, x) => test(x) ? h : null));
const stairScene = {
  version: 1, camera, navigation: {
    origin: [0, 0, -0.5], cell_size: 0.5, rows: flight(x => x < 4),
    layers: [{rows: flight(x => x >= 4)}],
    links: [{from: [0, 3, 1], to: [1, 4, 1]}],
  },
  entities: [
    ...stairHeights.map((h, x) => box("tread-" + x, [x * 0.5, (h - 0.2) / 2, 0], [0.5, h + 0.2, 1.5])),
    guide,
  ],
};

let server, browser;
try {
  await newProject(root);
  const manifest = join(root, "Cargo.toml");
  await writeFile(manifest, (await readFile(manifest, "utf8")).replace("default-features = false", "default-features = true"));
  await mkdir(join(root, "scenes"));
  await mkdir(join(root, "prefabs"));
  await writeFile(join(root, "prefabs/elevator.json"), JSON.stringify({
    version: 1, entities: [box("deck", [0, 2.9, 0], [0.99, 0.2, 0.99], "kinematic")],
  }));
  await writeFile(join(root, "scene.json"), JSON.stringify(liftScene));
  await writeFile(join(root, "scenes/stairs.json"), JSON.stringify(stairScene));
  await writeFile(join(root, "scenes/disconnected.json"), JSON.stringify({
    ...liftScene,
    instances: [{...liftScene.instances[0], source: "../prefabs/elevator.json"}],
    navigation: {...liftScene.navigation, links: []},
  }));
  await writeFile(join(root, "src/logic.rs"), `use engine_core::{Contact, GameLogic, Input, NavAgent, NavProfile, World, DT};
#[derive(Default)]
pub struct Blank { guide: NavAgent }
impl GameLogic for Blank {
    fn start(&mut self, _: &mut World) {
        self.guide = NavAgent::new(NavProfile {
            radius: 0.15, height: 1.4, max_step: 0.23, max_slope_degrees: 38.,
        }, 0.7);
    }
    fn pre_physics(&mut self, w: &mut World, _: Input) {
        if w.key("elevator/deck").is_some() {
            let phase = w.tick % 660;
            let top = match phase {
                0..180 => 3.,
                180..330 => (330 - phase) as f32 * 0.02,
                330..510 => 0.,
                _ => (phase - 510) as f32 * 0.02,
            };
            w.set_position("elevator/deck", [3., top - 0.1, 0.]);
        }
    }
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        let goal = if input.x < 0. { [0., 0., 0.] }
            else if w.key("elevator/deck").is_some() { [0., 3., 0.] }
            else { [3.5, 0.9, 0.] };
        self.guide.set_target(goal);
        let status = self.guide.advance(w, "guide", 2.4, DT);
        w.hud.message = format!("{status:?}");
    }
}`);
  await buildProject(root);
  server = await serve(join(root, "dist"));
  browser = await chromium.launch({channel: "chrome", executablePath: process.env.CHROME_PATH,
    args: ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"]});
  const results = [];
  for (const [renderer, backend] of [["webgpu", "BrowserWebGpu"], ["webgl2", "Gl"]]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.url + "/?paused&renderer=" + renderer);
    await page.waitForFunction(() => window.engine || window.engineError);
    const result = await page.evaluate(async () => {
      const game = window.engine;
      const pos = (f, id) => f.entities.find(e => e.id === id).position;
      function travel(direction, maxTicks, lift) {
        let waiting, rideTicks = 0, worstRideError = 0, maxVerticalStep = 0, previous, frame;
        for (let tick = 1; tick <= maxTicks; tick++) {
          frame = game.step(1 / 60, {x: direction});
          const p = pos(frame, "guide");
          if (previous) maxVerticalStep = Math.max(maxVerticalStep, Math.abs(p[1] - previous[1]));
          previous = p;
          if (lift) {
            const deckTop = pos(frame, "elevator/deck")[1] + 0.1;
            if (direction === 1 && tick === 150) waiting = {npc: p, deckTop, status: frame.hud.message};
            if (Math.abs(p[0] - 3) < 0.2 && deckTop > 0.35 && deckTop < 2.65) {
              rideTicks++;
              worstRideError = Math.max(worstRideError, Math.abs(p[1] - 0.7 - deckTop));
            }
          }
          if (frame.hud.message === "Arrived")
            return {ticks: tick, position: p, waiting, rideTicks, worstRideError, maxVerticalStep};
        }
        throw Error("Navigation timed out: " + JSON.stringify({status:frame.hud.message, npc:previous,
          deck:lift && pos(frame, "elevator/deck"), direction}));
      }
      const up = travel(1, 1500, true), down = travel(-1, 1500, true);
      await game.changeScene("scenes/stairs.json");
      const climb = travel(1, 250, false), descend = travel(-1, 250, false);
      await game.changeScene("disconnected.json");
      const noLink = game.step(1 / 60, {x: 1});
      return {backend: game.backend(), up, down, climb, descend,
        disconnected: {position: pos(noLink, "guide"), status: noLink.hud.message}};
    });
    assert.deepEqual(errors, []);
    assert.equal(result.backend, backend);
    const arrived = (segment, x, y) => {
      assert(Math.abs(segment.position[0] - x) < 0.035 && Math.abs(segment.position[1] - (y + 0.7)) < 0.04,
        "Unexpected arrival " + JSON.stringify(segment));
    };
    arrived(result.up, 0, 3);
    arrived(result.down, 0, 0);
    arrived(result.climb, 3.5, 0.9);
    arrived(result.descend, 0, 0);
    assert(result.up.waiting.status === "Blocked" && result.up.waiting.deckTop > 2.95 && result.up.waiting.npc[0] <= 2.35 &&
      Math.abs(result.up.waiting.npc[1] - 0.7) < 0.04, "NPC must wait on the landing");
    for (const leg of [result.up, result.down]) {
      assert(leg.rideTicks > 90 && leg.worstRideError < 0.05 && leg.maxVerticalStep < 0.055,
        "NPC must ride continuously in contact with the moving platform: " + JSON.stringify(leg));
    }
    assert.equal(result.disconnected.status, "Unreachable");
    assert(Math.abs(result.disconnected.position[1] - 0.7) < 0.04);
    results.push(result);
    await page.close();
  }
  const report = JSON.stringify({browser: browser.version(), results}, null, 2) + "\n";
  if (process.argv[2]) await writeFile(process.argv[2], report);
  console.log(report);
} finally {
  await browser?.close();
  await server?.stop();
  await rm(root, {recursive: true, force: true});
}
