// A clean consumer creates and removes two compound templates at runtime.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { newProject, buildProject } from "../tools/project.mjs";
import { preview } from "../tools/preview.mjs";

const project = await mkdtemp(join(tmpdir(), "sdk-prefab-spawn-"));
try {
  await newProject(project);
  await mkdir(join(project, "prefabs"));
  await writeFile(
    join(project, "scene.json"),
    JSON.stringify({
      version: 1,
      spawnables: { switch: "prefabs/switch.json" },
    }),
  );
  await writeFile(
    join(project, "prefabs/switch.json"),
    JSON.stringify({
      version: 1,
      entities: [
        { id: "base", components: { light: { $entity: "bulb" } } },
        { id: "bulb", parent: "base", position: [0, 1, 0], shape: "sphere" },
      ],
    }),
  );
  await writeFile(
    join(project, "src/logic.rs"),
    `use engine_core::{GameLogic, World, Input, Contact, PrefabPose, PrefabInstance};
#[derive(Default)]
pub struct Blank { instances: Vec<PrefabInstance> }
impl GameLogic for Blank {
    fn fixed_update(&mut self, world:&mut World, input:Input, _: &[Contact]) {
        if !input.interact { return; }
        if self.instances.is_empty() {
            for (id,x) in [("left",-2.),("right",2.)] {
                let pose = PrefabPose {position:[x,0.,0.], ..Default::default()};
                self.instances.push(world.instantiate("switch",id,pose).unwrap());
                let target=world.get(&format!("{id}/base")).unwrap().components["light"].as_str().unwrap();
                assert!(world.get(target).is_some());
            }
        } else {
            for handle in self.instances.drain(..) {world.remove_instance(handle);}
        }
        world.hud.score=self.instances.len() as i32;
    }
}`,
  );
  await buildProject(project);
  const results = [];
  for (const renderer of ["auto", "webgl2"]) {
    const player = await preview(project, { renderer });
    try {
      assert.equal((await player.state()).frame.entities.length, 0);
      player.input({ interact: true });
      const spawned = await player.step(2);
      assert.equal(spawned.hud.score, 2);
      const ids = spawned.entities.map((e) => e.id);
      assert.deepEqual(ids, [
        "left/base",
        "left/bulb",
        "right/base",
        "right/bulb",
      ]);
      const poses = spawned.entities.map((e) => e.position);
      assert.deepEqual(poses, [
        [-2, 0, 0],
        [-2, 1, 0],
        [2, 0, 0],
        [2, 1, 0],
      ]);
      player.input({ interact: true });
      const cleared = await player.step(1);
      assert.equal(cleared.entities.length, 0);
      assert.equal(cleared.hud.score, 0);
      assert.deepEqual(player.errors, []);
      results.push({
        backend: (await player.state()).backend,
        spawned: ids,
        positions: poses,
        remaining: cleared.entities.length,
      });
    } finally {
      await player.stop();
    }
  }
  const report =
    JSON.stringify(
      {
        test: "external game, compound runtime prefab, component references and complete removal",
        results,
      },
      null,
      2,
    ) + "\n";
  if (process.argv[2]) await writeFile(process.argv[2], report);
  console.log(report);
} finally {
  await rm(project, { force: true, recursive: true });
}
