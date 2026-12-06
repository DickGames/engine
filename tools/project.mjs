import { webSize } from "./web-size.mjs";
import { sourceRevision } from "./revisions.mjs";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  readdir,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  join,
  resolve,
  relative,
  delimiter,
} from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { precompress, representation } from "./web-compression.mjs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { atomicWrite, exists, inside, projectPath, run } from "./files.mjs";
import { sceneCompiler } from "./scene-cache.mjs";
import { exportPlayerUI } from "./export-ui.mjs";
import { modelInfo } from "./cook.mjs";
import { refreshAssets } from "./assets.mjs";

export const sdk = fileURLToPath(new URL("../", import.meta.url));
const template = join(sdk, "examples", "blank");
const marker = ".engine-export";
export async function newProject(path) {
  path = resolve(path);
  if (await exists(path)) {
    if ((await readdir(path)).length)
      throw Error("Project directory must be empty");
  } else await mkdir(path, { recursive: true });
  path = await realpath(path);
  await cp(template, path, {
    recursive: true,
    filter: (source) =>
      !["target", "dist", ".engine-cache"].includes(basename(source)),
  });
  await atomicWrite(join(path,"game.json"),JSON.stringify({id:randomUUID()},null,2) + "\n");
  const manifest = join(path, "Cargo.toml");
  const text = await readFile(manifest, "utf8");
  const edited = text.replace(
    /(engine-core\s*=\s*\{[^}\n]*?path\s*=\s*)"[^"]*"/,
    (_, prefix) =>
      prefix + JSON.stringify(relative(path, join(sdk, "crates/core"))),
  );
  if (
    edited === text &&
    !text.includes(relative(path, join(sdk, "crates/core")))
  )
    throw Error("Template missing engine-core path dependency");
  await atomicWrite(manifest, edited);
  return { project: path };
}

export async function buildProject(path) {
  const root = await realpath(path);
  const env = {
    ...process.env,
    PATH: [join(homedir(), ".cargo", "bin"), process.env.PATH].join(
      delimiter,
    ),
  };
  const cargo = env.CARGO || "cargo";
  const metadata = JSON.parse(
    await run(
      cargo,
      [
        "+stable",
        "metadata",
        "--no-deps",
        "--format-version",
        "1",
        "--manifest-path",
        join(root, "Cargo.toml"),
      ],
      { cwd: root, env, quiet: true },
    ),
  );
  const project = metadata.packages.find(
    (pkg) => pkg.manifest_path === join(root, "Cargo.toml"),
  );
  const cdylib = project?.targets.find((t) => t.crate_types.includes("cdylib"));
  if (!cdylib) throw Error("Project must have a Rust cdylib game target");
  const dist = await projectPath(root, "dist");
  if ((await exists(dist)) && !(await exists(join(dist, marker))))
    throw Error(
      "dist belongs to a different tool; choose an empty project directory",
    );
  const cache = await projectPath(root, ".engine-cache");
  await mkdir(cache, { recursive: true });
  const lock = join(cache, "build.lock");
  try {
    await mkdir(lock);
  } catch (e) {
    if (e.code === "EEXIST")
      throw Error("Build already active or stale .engine-cache/build.lock");
    throw e;
  }
  let stage, previous;
  try {
    stage = await mkdtemp(join(root, ".engine-cache", "export-"));
    const updated = await refreshAssets(root);
    const inputs = await sourceRevision(root);
    await run(
      cargo,
      [
        "+stable",
        "build",
        "--release",
        "--target",
        "wasm32-unknown-unknown",
        "--manifest-path",
        join(root, "Cargo.toml"),
      ],
      { cwd: root, env },
    );
    await run(
      env.WASM_BINDGEN || "wasm-bindgen",
      [
        "--target",
        "web",
        "--out-dir",
        stage,
        "--out-name",
        "game",
        join(
          metadata.target_directory,
          "wasm32-unknown-unknown",
          "release",
          cdylib.name.replaceAll("-", "_") + ".wasm",
        ),
      ],
      { cwd: root, env },
    );
    // Validate using the project's actual Rust game constructor, including its start hook.
    const compilation = [];
    const sceneEntries = await prepareSceneContent(root, stage, compilation);
    await atomicWrite(
      join(stage, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    try {
      await run(
        process.execPath,
        [join(sdk, "tools/validate-export.mjs"), root, stage, ...sceneEntries],
        { quiet: true },
      );
    } finally {
      await rm(join(stage, "package.json"), { force: true });
    }
    await run(process.execPath, [join(sdk, "web/build.mjs"), stage], { cwd: sdk, env });
    const report = { version: 1, assets: [] };
    const exported = join(stage, "assets");
    if (await exists(exported))
      for (const file of (
        await readdir(exported, { recursive: true })
      ).sort()) {
        if (file.endsWith(".glb"))
          report.assets.push({
            path: "assets/" + file,
            ...modelInfo(await readFile(join(exported, file))),
          });
      }
    await atomicWrite(
      join(stage, "asset-report.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    const districts = await (await import("./districts.mjs")).bakeDistricts(root,stage,sceneEntries,dist);
    await exportPlayerUI(root, stage, sdk);
    const sizes = await webSize(root, stage);
    if (env.ENGINE_BROTLI === "1") await precompress(stage, sizes);
    await atomicWrite(join(stage, "web-size.json"), JSON.stringify(sizes, null, 2) + "\n");
    if (inputs !== await sourceRevision(root)) throw Error("Project changed during build. Retry.");
    await atomicWrite(join(stage,"author-revision.txt"), inputs+"\n");
    await atomicWrite(join(stage, marker), "1\n");
    if (await exists(dist)) {
      previous = join(cache, "previous-" + randomUUID());
      await rename(dist, previous);
    }
    try {
      await rename(stage, dist);
    } catch (e) {
      if (previous) await rename(previous, dist);
      throw e;
    }
    if (previous) await rm(previous, { recursive: true, force: true });
    return { project: root, dist, reimported: updated, compilation, districts, gzipBytes: sizes.gzipBytes, ...(sizes.brotliBytes ? {brotliBytes:sizes.brotliBytes} : {}) };
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
    await rm(lock, { recursive: true, force: true });
  }
}
// The desktop and web hosts consume exactly the same flattened level files.
export async function prepareSceneContent(root, stage, compilation = []) {
  await mkdir(stage, { recursive: true });
  const entries = ["scene.json"];
  for (const dir of ["scenes", "assets"]) {
    const source = await projectPath(root, dir);
    if (!await exists(source)) continue;
    await copyAssets(source, join(stage, dir));
    for (const file of (await readdir(source, {recursive:true})).sort()) {
      if (!file.endsWith(".json")) continue;
      const entry = join(dir,file).replaceAll("\\","/");
      let authored;
      try { authored = JSON.parse(await readFile(join(stage,entry),"utf8")); }
      catch (error) {
        if (dir === "assets") continue;
        throw Error(entry + ": " + error.message);
      }
      // Prior SDKs stored levels alongside arbitrary asset metadata.
      if (dir === "assets" && (authored?.version !== 1 ||
          (!Array.isArray(authored.entities) && !Array.isArray(authored.instances)))) continue;
      if (authored?.fragment === true) {
        // Fragments may intentionally omit the player required by this game's start hook.
        await rm(join(stage,entry));
        continue;
      }
      entries.push(entry);
    }
  }
  const assetRoot = join(await realpath(stage), "assets");
  const compile = await sceneCompiler(root);
  const clipsByAsset = new Map();
  for (const entry of entries) {
    const {scene, ...summary} = await compile(entry);
    compilation.push(summary);
    const actors = [...scene.entities, ...Object.values(scene.prefab_library || {}).flat()];
    for (const actor of actors.filter(entity => entity.animator)) {
      for (const asset of [actor.asset, actor.lod?.asset].filter(Boolean)) {
        const path = await projectPath(stage, join(dirname(entry), asset));
        if (!inside(assetRoot, path))
          throw Error(entry + " " + actor.id + ": expected a project asset " + asset);
        if (!clipsByAsset.has(path))
          clipsByAsset.set(path, modelInfo(await readFile(path)).clipNames);
        for (const {clip} of Object.values(actor.animator.states)) {
          if (clipsByAsset.get(path).filter(name => name === clip).length !== 1)
            throw Error(entry + " " + actor.id + ": expected one clip named " + clip + " in " + asset);
        }
      }
    }
    await atomicWrite(join(stage,entry),JSON.stringify(scene) + "\n");
  }
  return entries;
}
async function copyAssets(src, dst) {
  await mkdir(dst, { recursive: true });
  for (const ent of await readdir(src, { withFileTypes: true })) {
    if (ent.isSymbolicLink())
      throw Error("Asset symlinks are unsupported: " + ent.name);
    if (ent.isDirectory())
      await copyAssets(join(src, ent.name), join(dst, ent.name));
    else if (ent.isFile())
      await copyFile(join(src, ent.name), join(dst, ent.name));
  }
}
const types = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".html": "text/html",
  ".css": "text/css",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".ogg": "audio/ogg",
};
export async function serve(dist, port = 0) {
  const root = await realpath(dist);
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      const url = new URL(req.url, "http://127.0.0.1");
      const name = decodeURIComponent(url.pathname).slice(1) || "index.html";
      if (name.split("/").some((s) => s.startsWith(".")))
        throw Error("Invalid path");
      const path = await projectPath(root, name);
      const info = await stat(path);
      if (!info.isFile()) throw Error("Missing");
      const variant = await representation(root, name, path, req.headers["accept-encoding"]);
      if (!variant) {
        res.writeHead(406, { Vary: "Accept-Encoding" }).end();
        return;
      }
      const body = variant.body ?? (req.method === "HEAD" ? undefined : await readFile(path));
      res.writeHead(200, {
        Vary: "Accept-Encoding",
        "Content-Length": body?.length ?? info.size,
        ...(variant.encoding ? { "Content-Encoding": variant.encoding } : {}),
        "Content-Type": types[extname(path)] || "application/octet-stream",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    }
  });
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", accept);
  });
  return {
    url: "http://127.0.0.1:" + server.address().port,
    stop: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
