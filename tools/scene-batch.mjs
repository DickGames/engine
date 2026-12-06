import {verifyPlacement} from "./spatial.mjs";
import {createHash} from "node:crypto";
import {mkdir, readFile, readdir, rmdir} from "node:fs/promises";
import {relative, join} from "node:path";
import {atomicWrite, exists, projectPath} from "./files.mjs";
import {composeScene} from "./compose.mjs";
import {editEntities, sceneChanges, scenePath} from "./scenes.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");

// Validate consumers too. A renamed prefab child can invalidate an unchanged
// parent's override. Never publish intermediate versions for validation.
async function documents(root, edited) {
  const paths = new Set(edited);
  if (await exists(await projectPath(root,"scene.json"))) paths.add("scene.json");
  for (const dir of ["scenes","prefabs"]) {
    const base = await projectPath(root,dir);
    if (!(await exists(base))) continue;
    for (const entry of await readdir(base,{recursive:true,withFileTypes:true})) {
      const path = join(dir,relative(base,entry.parentPath),entry.name);
      if (entry.isFile() && scenePath(path)) paths.add(path);
    }
  }
  return [...paths].sort();
}

export function applyBatch(root,{edits,dryRun=false}) {
  if (typeof dryRun !== "boolean" || !Array.isArray(edits) || !edits.length ||
      edits.some(e=>!Array.isArray(e.operations) || !e.operations.length))
    throw Error("Expected edits with operations and optional boolean dryRun");
  return transact(root,edits,dryRun,false);
}

export function restoreBatch(root,files) {
  return transact(root,files,false,true);
}

async function transact(root,edits,dryRun,restore) {
  const requests = new Map(edits.map(e=>[e.path,e]));
  if (!requests.size || requests.size!==edits.length || [...requests.keys()].some(p=>!scenePath(p)))
    throw Error("Expected distinct scene paths");
  const locks=[], files=[], overlay=new Map();
  try {
    const paths=await documents(root,requests.keys());
    for (const path of paths) {
      const target=await projectPath(root,path);
      const lock=target+".edit-lock";
      await mkdir(lock);
      locks.push(lock);
      const request=requests.get(path);
      if (!request) continue;
      const original=await readFile(target,"utf8");
      const revision=hash(original);
      const expected=restore ? request.revision : request.expectedRevision;
      // A partially written checkpoint may include files already restored.
      if (restore && original===request.original) continue;
      if (revision!==expected) throw Error("Revision conflict: "+path);
      const before=JSON.parse(original);
      const after=restore ? JSON.parse(request.original) :
        await editEntities(structuredClone(before),request.operations,root,path);
      const text=restore ? request.original : JSON.stringify(after,null,2)+"\n";
      overlay.set(path,after);
      files.push({path,target,original,text,revision,proposedRevision:hash(text),
        changes:sceneChanges(before,after)});
    }
    for (const path of paths) {
      const compiled=await composeScene(root,path,undefined,overlay);
      if(!restore)await verifyPlacement(root,path,compiled,requests.get(path)?.requirePlacement);
    }
    const result={dryRun,files:files.map(({path,revision,proposedRevision,changes})=>
      ({path,revision:dryRun?revision:proposedRevision,proposedRevision,changes}))};
    if (dryRun || !files.length) return result;
    const record=JSON.stringify({files:files.map(f=>({
      path:f.path,revision:f.proposedRevision,original:f.original
    }))});
    const checkpoint=hash(record);
    await atomicWrite(await projectPath(root,".engine-cache/undo/"+checkpoint+".json"),record);
    const written=[];
    try {
      for (const f of files) {
        if (await readFile(f.target,"utf8")!==f.original) throw Error("Revision conflict: "+f.path);
        await atomicWrite(f.target,f.text);
        written.push(f);
      }
    } catch (error) {
      const conflicts=[];
      for (const f of written.reverse()) {
        try {
          if (await readFile(f.target,"utf8")!==f.text) throw Error("Changed externally");
          await atomicWrite(f.target,f.original);
        } catch { conflicts.push(f.path); }
      }
      throw Error(error.message+"; checkpoint "+checkpoint+
        (conflicts.length ? "; manual recovery: "+conflicts.join(", ") : "; rolled back"));
    }
    return {...result,checkpoint};
  } finally {
    await Promise.all(locks.map(lock=>rmdir(lock)));
  }
}
