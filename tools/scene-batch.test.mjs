import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {applyBatch} from "./scene-batch.mjs";
import {inspectScene,undoScene} from "./scenes.mjs";

test("linked rename validates consumers, previews, rejects stale undo and restores exact bytes",async t=>{
  const root=await mkdtemp(join(tmpdir(),"scene-batch-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const prefab="prefabs/item.json", path="scene.json";
  const instances=id=>[{id:"item",source:prefab,overrides:{[id]:{shape:"sphere"}}}];
  const originals=[JSON.stringify({version:1,entities:[{id:"old"}]}),
    JSON.stringify({version:1,entities:[],instances:instances("old")})];
  await mkdir(join(root,"prefabs"));
  await writeFile(join(root,prefab),originals[0]);
  await writeFile(join(root,path),originals[1]);
  const read=p=>readFile(join(root,p),"utf8");
  const rev=async p=>(await inspectScene(root,p)).revision;
  const edits=[
    {path:prefab,expectedRevision:await rev(prefab),operations:[{op:"remove",id:"old"},{op:"add",entity:{id:"new"}}]},
    {path,expectedRevision:await rev(path),operations:[{op:"scene",values:{instances:instances("new")}}]}
  ];
  await assert.rejects(applyBatch(root,{edits:edits.slice(0,1)}),/override target/);
  await applyBatch(root,{edits,dryRun:true});
  assert.deepEqual(await Promise.all([read(prefab),read(path)]),originals);
  const {checkpoint}=await applyBatch(root,{edits});
  const changed=await read(path),child=await read(prefab);
  await writeFile(join(root,path),changed+" ");
  await assert.rejects(undoScene(root,{checkpoint}),/Revision conflict/);
  assert.equal(await read(prefab),child);
  await writeFile(join(root,path),changed);
  const inverse=await undoScene(root,{checkpoint});
  assert.deepEqual(await Promise.all([read(prefab),read(path)]),originals);
  await undoScene(root,inverse);
  assert.equal(await read(path),changed);
});
