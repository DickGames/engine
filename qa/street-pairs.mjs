// Compare paired outputs of crowd-bench before interpreting the timing difference.
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {policies} from "./crowd-runner.mjs";

const dir=process.argv[2];
const rows=[];
for(const api of ["webgpu","webgl2"])for(const policy of policies){
  const pair=[];
  for(const split of [false,true]){
    const base=join(dir,api+"-street-gpu"+(split?"-split":"")+"-100-"+policy);
    const r=JSON.parse(await readFile(base+".json","utf8"));
    assert.equal(r.backend,api==="webgpu"?"BrowserWebGpu":"Gl");
    assert.equal(r.policy,policy);
    assert.ok(r.street && !r.hidden && !r.sync && !r.smoothing);
    assert.equal(Boolean(r.outfits),split);
    assert.equal(r.visibility.visible,100);
    if(split)assert.equal(r.visibility.partPixels.filter(n=>n>0).length,200);
    assert.equal(r.gpu.missing,0);
    assert.equal(r.gpu.duration.count,r.samples.length);
    const png=createHash("sha256").update(await readFile(base+".png")).digest("hex");
    pair.push({png,viewer:r.inputs.viewer,runner:r.inputs.runner,model:r.inputs.model,
      browser:r.browser,resolution:r.resolution,warmup:r.warmup,
      geometry:r.samples.map(s=>[s.triangles,s.paletteBytes])});
    rows.push({api,policy,parts:split?2:1,png,frames:r.samples.length,
      draws:r.stats.drawCalls,gpu:r.gpu.duration.p95,submit:r.submit.p95,interval:r.interval.p95});
  }
  assert.deepEqual(pair[0],pair[1],api+" "+policy+" differs in image, inputs or geometry");
}
console.log(JSON.stringify(rows,null,2));
