import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {atomicWrite,exists,projectPath} from "./files.mjs";
import {cookGLB,cookVersion,modelInfo} from "./cook.mjs";

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");

// Share work across instances, districts and subsequent exports. An explicit
// author LOD always wins. Keep the original if simplification cannot save work.
export function districtLod(root,stage,settings,store) {
  const {ratio,distance,minTriangles=500}=settings;
  if (!(Number.isFinite(ratio) && ratio>0 && ratio<1 &&
        Number.isFinite(distance) && distance>0 &&
        Number.isSafeInteger(minTriangles) && minTriangles>=0))
    throw Error("Invalid autoLod ratio, distance or minTriangles");
  const results=new Map();
  async function generate(key) {
    const bytes=await readFile(await projectPath(stage,"districts/objects/"+key));
    const info=modelInfo(bytes);
    if (info.skins || info.clips || info.hasBlend || info.triangles<minTriangles) return null;
    const recipe=hash(JSON.stringify([key,cookVersion,ratio]));
    const cache=await projectPath(root,".engine-cache/district-lod/"+recipe+".json");
    let low;
    if (await exists(cache)) {
      let saved;
      try { saved=JSON.parse(await readFile(cache,"utf8")); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (typeof saved?.data==="string") {
        const candidate=Buffer.from(saved.data,"base64");
        if (hash(candidate)===saved.digest) low=candidate;
      }
    }
    if (!low) {
      low=(await cookGLB(bytes,{lod:ratio})).low;
      if (!low) return null;
      await atomicWrite(cache,JSON.stringify({digest:hash(low),data:low.toString("base64")}));
    }
    const reduced=modelInfo(low);
    if (!reduced.triangles || reduced.triangles>=info.triangles ||
        reduced.geometryUploadEstimateBytes>=info.geometryUploadEstimateBytes) return null;
    return {asset:await store(low,".glb"),distance};
  }
  return async key=>{
    if (!results.has(key)) results.set(key,generate(key));
    return results.get(key);
  };
}
