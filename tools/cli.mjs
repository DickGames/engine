#!/usr/bin/env node
import { resolve, join } from "node:path";
import { readFile } from "node:fs/promises";
import { buildProject, newProject, serve } from "./project.mjs";
import { importAsset } from "./assets.mjs";
import { atomicWrite, run } from "./files.mjs";

const [command, folder, ...rest] = process.argv.slice(2);
const project = resolve(folder || ".");
const usage =
  "Commands: compare DIR BEFORE_REPORT AFTER_REPORT [CHANGES_JSON] | pack-skinned OUTPUT.glb PARTS_JSON | pack-rigid SOURCE.glb OUTPUT.glb | ui-snapshot DIR STATE.json OUTPUT.png [WIDTH HEIGHT] | route DIR STEPS.json [OPTIONS_JSON] | layout FILE.json | scene DIR inspect|apply|batch|undo|status [JSON] | new DIR | compose DIR [LEVEL.json] | build DIR | run DIR [PORT] | native DIR [--capture OUTPUT.png] | serve DIR [PORT] | test DIR | import DIR SOURCE [NAME] [--lod RATIO] | mcp DIR | play DIR [REPLAY.json] [CAPTURE.png]";
async function main() {
  switch (command) {
    case "compare": return (await import("./route-compare.mjs")).compareRoutes(project,{before:rest[0],after:rest[1],changes:JSON.parse(rest[2]??"[]")});
    case "pack-skinned": return (await import("./skinned-outfit.mjs")).packFile(JSON.parse(rest[0]),project);
    case "pack-rigid": return (await import("./rigid-outfit.mjs")).packFile(project,rest[0]);
    case "ui-snapshot": {
      if (![2,4].includes(rest.length) || !rest[1].endsWith(".png")) throw Error(usage);
      const {snapshot}=await import("./ui-snapshot.mjs");
      const state=JSON.parse(await readFile(rest[0],"utf8"));
      const png=await snapshot(project,state,...rest.slice(2).map(Number));
      const path=resolve(rest[1]);
      await atomicWrite(path,png);
      return {path};
    }
    case "layout": return (await import("./layout.mjs")).arrange(JSON.parse(await readFile(project,"utf8")));
    case "scene": {
      if (rest[0] === "batch") return (await import("./scene-batch.mjs")).applyBatch(project, JSON.parse(rest[1]));
      if (rest[0] === "status") return (await import("./revisions.mjs")).revisionStatus(project);
      const {queryScene, applyScene, undoScene} = await import("./scenes.mjs");
      const action = new Map([["inspect",queryScene],["apply",applyScene],["undo",undoScene]]).get(rest[0]);
      if (!action) throw Error(usage);
      return action(project, JSON.parse(rest[1] || "{}"));
    }
    case "new":
      return newProject(project);
    case "compose":
      return (await import("./compose.mjs")).composeScene(project, rest[0]);
    case "build":
      return buildProject(project);
    case "run":
    case "serve": {
      if (command === "run") await buildProject(project);
      const port = Number(rest[0] || 0);
      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw Error("Invalid port");
      const server = await serve(join(project, "dist"), port);
      console.log(server.url);
      for (const signal of ["SIGTERM", "SIGINT"])
        process.once(signal, () => server.stop());
      return;
    }
    case "import": {
      if (!rest[0]) throw Error("Missing asset source");
      const args = rest.slice(1);
      let name, lod;
      if (args.length && args[0] !== "--lod") name = args.shift();
      if (args.length) {
        if (args.length !== 2 || args[0] !== "--lod")
          throw Error("Expected --lod RATIO");
        lod = Number(args[1]);
      }
      return importAsset(project, resolve(rest[0]), name, { lod });
    }
    case "native":
      if(rest.length && (rest.length!==2 || rest[0]!=="--capture" || !rest[1].endsWith(".png")))throw Error(usage);
      return (await import("./native.mjs")).runNative(project,rest[1]);
    case "test":
      await run(
        process.env.CARGO || "cargo",
        ["test", "--manifest-path", join(project, "Cargo.toml")],
        { cwd: project },
      );
      return { passed: true };
    case "mcp":
      return (await import("./mcp.mjs")).startMcp(project);
    case "route": {
      const result = await (await import("./route.mjs")).runRoute(project, JSON.parse(await readFile(rest[0],"utf8")),JSON.parse(rest[1] || "{}"));
      if (!result.passed) process.exitCode = 1;
      return result;
    }
    case "play": {
      const session = await (await import("./preview.mjs")).preview(project);
      try {
        if (rest[0])
          for (const entry of JSON.parse(await readFile(rest[0], "utf8"))) {
            session.input(entry.input);
            await session.step(entry.ticks);
          }
        if (rest[1])
          await atomicWrite(resolve(rest[1]), await session.capture());
        return { state: await session.state(), errors: session.errors };
      } finally {
        await session.stop();
      }
    }
    case "help":
    case "--help":
    case undefined:
      console.log(usage);
      return;
    default:
      throw Error(usage);
  }
}
main()
  .then((result) => {
    if (result !== undefined) console.log(JSON.stringify(result));
  })
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
