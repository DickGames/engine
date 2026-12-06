import {createHash} from "node:crypto";
import {readFile,copyFile,mkdir} from "node:fs/promises";
import {dirname,join,extname,posix} from "node:path";
import {atomicWrite,exists,projectPath} from "./files.mjs";
import {validateDistricts} from "../web/districts.mjs";

const hash=data=>createHash("sha256").update(data).digest("hex");
const manifestPath="districts/manifest.json";

// Compare the immediately installed build, even when rollback retains an older one.
function changes(current,previous) {
  const old=new Map(previous?.districts.map(d=>[d.id,d.content]));
  const result={added:[],changed:[],unchanged:[],removed:[],newBytes:0,sharedBytes:0};
  for (const d of current.districts) {
    const group=!old.has(d.id)?"added":old.get(d.id)===d.content?"unchanged":"changed";
    result[group].push(d.id);
    old.delete(d.id);
  }
  result.removed=[...old.keys()];
  for (const [key,r] of Object.entries(current.resources))
    result[previous?.resources[key]?"sharedBytes":"newBytes"]+=r.bytes;
  return result;
}

export async function bakeDistricts(root,stage,entries,previous) {
  const source=await projectPath(root,"districts.json");
  if (!await exists(source)) return null;
  const spec=JSON.parse(await readFile(source,"utf8"));
  const resources={}, districts=[], inputs=new Map();
  async function store(bytes,extension) {
    if (![".glb",".bin",".json"].includes(extension)) throw Error("Unsupported district payload");
    const key=hash(bytes)+extension;
    if (!resources[key]) {
      await atomicWrite(await projectPath(stage,"districts/objects/"+key),bytes);
      resources[key]={bytes:bytes.length};
    }
    return key;
  }
  async function asset(name) {
    if (!name.startsWith("assets/") || posix.normalize(name)!==name || name.includes("\\"))
      throw Error("Expected exported asset: "+name);
    if (!inputs.has(name)) inputs.set(name,await store(await readFile(await projectPath(stage,name)),extname(name)));
    return inputs.get(name);
  }
  const autoLod=spec.autoLod
    ? (await import("./district-lod.mjs")).districtLod(root,stage,spec.autoLod,store)
    : null;
  for (const d of spec.districts) {
    if (!entries.includes(d.scene)) throw Error("Unknown exported scene: "+d.scene);
    const scene=JSON.parse(await readFile(await projectPath(stage,d.scene),"utf8"));
    const required=new Set(), far=new Set(), detail=new Set();
    const models=[];
    const payload=path=>asset(posix.join(posix.dirname(d.scene),path));
    for (const entity of [...scene.entities,...Object.values(scene.prefab_library??{}).flat()]) {
      if (!entity.asset) continue;
      entity.asset=await payload(entity.asset);
      if (entity.lod?.asset) entity.lod.asset=await payload(entity.lod.asset);
      else if (autoLod && !entity.animator) {
        const generated=await autoLod(entity.asset);
        if (generated) entity.lod=generated;
      }
      if (entity.lod?.asset) {
        far.add(entity.lod.asset);
        detail.add(entity.asset);
      } else far.add(entity.asset);
      models.push({id:entity.id,near:entity.asset,far:entity.lod?.asset ?? entity.asset});

    }
    const groups=spec.autoHlod
      ? await (await import("./district-groups.mjs")).bakeGroups(root,stage,scene.entities,spec.autoHlod,store)
      : [];
    if(groups.length){
      const grouped=new Set(groups.flatMap(g=>g.members.map(m=>m.id)));
      far.clear();
      for(const e of scene.entities)if(e.asset)(grouped.has(e.id)?detail:far).add(e.lod?.asset??e.asset);
      for(const e of Object.values(scene.prefab_library??{}).flat())if(e.asset)far.add(e.lod?.asset??e.asset);
      for(const g of groups)far.add(g.asset);
    }
    for (const [tier,set] of [["required",required],["far",far],["detail",detail]])
      for (const path of d[tier]??[]) set.add(await asset(path));
    const key=await store(Buffer.from(JSON.stringify(scene)),".json");
    required.add(key);
    far.add(key);
    const record={...(groups.length?{groups}:{}),id:d.id,source:d.scene,bounds:d.bounds,entry:d.entry,scene:key,
      required:[...required].sort(),far:[...far].sort(),detail:[...detail].sort()};
    const size=keys=>[...new Set(keys)].reduce((sum,k)=>sum+resources[k].bytes,0);
    const costs={
      ...(groups.length?{groupCount:groups.length,groupBatches:groups.map(({before,after})=>({before,after}))}:{}),
      supportBytes:size(required),farBytes:size([...required,...far]),
      fullBytes:size([...required,...far,...detail]),
      largestModels:models.map(m=>({...m,bytes:size([m.near,m.far])}))
        .sort((a,b)=>b.bytes-a.bytes).slice(0,10),
    };
    districts.push({...record,costs,content:hash(JSON.stringify(record))});
  }
  const manifest=validateDistricts({version:spec.version,id:spec.id,revision:spec.revision,
    start:spec.start,districts,resources});
  // Archive only the current and preceding manifests, without recursively
  // including release history in the resource graph.
  async function archive(world) {
    const data=JSON.stringify(world);
    await atomicWrite(await projectPath(stage,"districts/objects/"+hash(data)+".json"),data);
  }
  await archive(manifest);
  let installed;
  // Keep the immediately preceding release available across the export swap.
  if (previous && await exists(previous)) {
    const old=await projectPath(previous,manifestPath);
    if (await exists(old)) {
      let prior=validateDistricts(JSON.parse(await readFile(old,"utf8")));
      installed=prior;
      // Re-exporting unchanged content must not consume the retention window.
      const history="districts/previous.json";
      if (JSON.stringify(prior)===JSON.stringify(manifest)) {
        const earlier=await projectPath(previous,history);
        if (await exists(earlier)) {
          const key=JSON.parse(await readFile(earlier,"utf8")).manifest;
          if (typeof key!=="string" || !/^[a-f0-9]{64}\.json$/.test(key))
            throw Error("Invalid previous district manifest key");
          const bytes=await readFile(await projectPath(previous,"districts/objects/"+key));
          if (hash(bytes)+".json"!==key) throw Error("Damaged previous district manifest");
          prior=validateDistricts(JSON.parse(bytes));
        }
      }
      await archive(prior);
      if (JSON.stringify(prior)!==JSON.stringify(manifest))
        await atomicWrite(await projectPath(stage,history),
          JSON.stringify({manifest:hash(JSON.stringify(prior))+".json"})+"\n");
      for (const key of new Set(prior.districts.flatMap(d=>[...d.required,...d.far,...d.detail]))) {
        if (resources[key]) continue;
        const path="districts/objects/"+key;
        const from=await projectPath(previous,path);
        const to=await projectPath(stage,path);
        if (hash(await readFile(from))!==key.split(".")[0]) throw Error("Damaged previous district payload");
        await mkdir(dirname(to),{recursive:true});
        await copyFile(from,to);
      }
    }
  }
  await atomicWrite(await projectPath(stage,manifestPath),JSON.stringify(manifest,null,2)+"\n");
  for (const name of ["districts.mjs","resource-stream.mjs","district-cache.mjs"])
    await copyFile(new URL("../web/"+name,import.meta.url),await projectPath(stage,"districts/"+name));
  return {path:manifestPath,changes:changes(manifest,installed),count:districts.length,costs:districts.map(({id,costs})=>({id,...costs})),uniqueBytes:Object.values(resources).reduce((n,r)=>n+r.bytes,0)};
}
