import {relative,join} from "node:path";
import {createHash} from "node:crypto";
import {readFile,readdir,realpath} from "node:fs/promises";
import {exists,projectPath} from "./files.mjs";

// Only project-owned authoring inputs. Never expose local paths or source text.
export async function sourceRevision(root) {
  root = await realpath(root);
  const hash = createHash("sha256");
  const files = ["web-budget.json","districts.json","scene.json","game.json","ui.json","components.schema.json","resources.schema.json","Cargo.toml"];
  for (const dir of ["src","sources","assets","scenes","prefabs"]) {
    const path = await projectPath(root,dir);
    if (!(await exists(path))) continue;
    for (const file of await readdir(path,{recursive:true,withFileTypes:true})) {
      if (file.isFile()) files.push(relative(root,join(file.parentPath,file.name)));
    }
  }
  for (const name of files.sort()) {
    const path = await projectPath(root,name);
    if (await exists(path)) hash.update(JSON.stringify([name,createHash("sha256").update(await readFile(path)).digest("hex")]));
  }
  return hash.digest("hex");
}
export async function builtRevision(root) {
  const path = await projectPath(root,"dist/author-revision.txt");
  return await exists(path) ? (await readFile(path,"utf8")).trim() : null;
}
export async function revisionStatus(root, running) {
  const source = await sourceRevision(root), build = await builtRevision(root);
  const status = value => !value ? "unknown" : value === source ? "matching" : "stale";
  return {source,build,buildStatus:status(build),...(running===undefined?{}:{running,sessionStatus:status(running)})};
}
