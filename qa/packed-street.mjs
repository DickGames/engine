// Compare a fresh packed run with the frozen two-part street baseline.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {gunzipSync} from "node:zlib";
import {join} from "node:path";
import {policies} from "./crowd-runner.mjs";

const baseline=new URL("./results/engine-2026-12-06/street/",import.meta.url);
for(const api of ["webgpu","webgl2"])for(const policy of policies){
  const ref=api+"-street-gpu-split-100-"+policy;
  const path=join(process.argv[2],api+"-packed-street-gpu-100-"+policy);
  const before=JSON.parse(gunzipSync(await readFile(new URL(ref+".json.gz",baseline))));
  const after=JSON.parse(await readFile(path+".json","utf8"));
  for(const key of ["backend","policy","resolution","warmup","count","street","sync","smoothing"])
    assert.deepEqual(after[key],before[key],key);
  assert.ok(after.inputs.packed && !after.hidden);
  for(const key of ["viewer","runner","model"])assert.equal(after.inputs[key],before.inputs[key]);
  assert.equal(after.visibility.visible,100);
  assert.equal(after.gpu.missing,0);
  assert.equal(after.samples.length,before.samples.length);
  for(const [i,a] of after.samples.entries()){
    const b=before.samples[i];
    assert.equal(a.triangles,b.triangles);
    assert.equal(a.paletteBytes,b.paletteBytes);
    assert.ok(a.draws<b.draws);
  }
  assert.ok((await readFile(path+".png")).equals(await readFile(new URL(ref+".png",baseline))),ref+" image changed");
  console.log(api,policy,before.stats.drawCalls,after.stats.drawCalls,before.submit.p95.toFixed(2),after.submit.p95.toFixed(2));
}
