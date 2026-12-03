// A short-lived process keeps successive validated WASM builds out of the MCP server's heap.
import { readFile, stat } from "node:fs/promises";
import { resolve, join, dirname, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { inside, projectPath } from "./files.mjs";

import { validateScene } from "./scenes.mjs";
const [root, stage, ...entries] = process.argv.slice(2);
const bindings = await import(pathToFileURL(join(stage, "game.js")).href);
bindings.initSync({ module: await readFile(join(stage, "game_bg.wasm")) });
for (const entry of entries) {
  const sceneFile = await projectPath(stage, entry);
  const text = await readFile(sceneFile, "utf8");
  await validateScene(root, JSON.parse(text));
  const game = new bindings.Game(text);
  try {
    const frame = JSON.parse(game.frame());
    const compiled = JSON.parse(text);
    const entities = [...compiled.entities, ...Object.values(compiled.prefab_library || {}).flat(), ...frame.entities];
    for (const entity of entities) {
      for (const asset of [entity.asset, entity.lod?.asset].filter(Boolean)) {
        const path = resolve(dirname(sceneFile), asset);
        if (
          !inside(join(stage, "assets"), path) ||
          !(await stat(await projectPath(stage, relative(stage, path)))).isFile()
        )
          throw Error(
            "Missing project asset " + entry + " " + entity.id + ": " + asset,
          );
      }
    }
  } finally {
    game.free();
  }
}
