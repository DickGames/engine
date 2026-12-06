import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {sceneCompiler} from "./scene-cache.mjs";

test("nested prefab invalidates its consumers, schema changes invalidate every entry",async t=>{
  const root=await mkdtemp(join(tmpdir(),"scene-cache-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for (const dir of ["scenes","prefabs"]) await mkdir(join(root,dir));
  const put=(file,data)=>writeFile(join(root,file),JSON.stringify(data));
  const shared="prefabs/lamp.json";
  const instance=source=>({version:1,instances:[{id:"a",source}]});
  await put(shared,{version:1,entities:[{id:"lamp"}]});
  await put("prefabs/room.json",instance("lamp.json"));
  await put("scene.json",instance("prefabs/room.json"));
  await put("scenes/second.json",instance("../prefabs/lamp.json"));
  await put("scenes/other.json",{version:1,entities:[]});
  async function build(){
    const compile=await sceneCompiler(root);
    return Promise.all(["scene.json","scenes/second.json","scenes/other.json"].map(compile));
  }
  const hits=results=>results.map(r=>r.reused);
  assert.deepEqual(hits(await build()),[false,false,false]);
  assert.deepEqual(hits(await build()),[true,true,true]);
  await put(shared,{version:1,entities:[{id:"light"}]});
  const next=await build();
  assert.deepEqual(hits(next),[false,false,true]);
  assert.equal(next[0].scene.entities[0].id,"a/a/light");
  await put("components.schema.json",{});
  assert.deepEqual(hits(await build()),[false,false,false]);
  await rm(join(root,shared));
  await assert.rejects(build(),/ENOENT/);
});
