// Build rigid group meshes in the first member's local space. The renderer can
// then reuse that instance slot without changing game entities or physics.
import {Document,NodeIO,Logger,PropertyType} from "@gltf-transform/core";
import {ALL_EXTENSIONS} from "@gltf-transform/extensions";
import {mergeDocuments,transformMesh,dedup,join,prune,unpartition} from "@gltf-transform/functions";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {atomicWrite,exists,projectPath} from "./files.mjs";
import {modelInfo} from "./cook.mjs";

const hash=data=>createHash("sha256").update(data).digest("hex");
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const quiet=new Logger(Logger.Verbosity.SILENT);
const defaults=e=>({id:e.id,asset:e.asset,position:e.position??[0,0,0],
  rotation:e.rotation??[0,0,0,1],scale:e.scale??[1,1,1],color:e.color??[1,1,1,1]});

export async function bakeGroups(root,stage,entities,settings,store){
  const {cellSize,distance,hysteresis=.1,maxMembers=32}=settings;
  if(![cellSize,distance].every(n=>Number.isFinite(n)&&n>0)||
    !Number.isFinite(hysteresis)||hysteresis<0||hysteresis>=1||
    !Number.isInteger(maxMembers)||maxMembers<2||maxMembers>128)throw Error("Invalid autoHlod settings");
  const bins=new Map(),sources=new Map(),groups=[];
  for(const e of entities){
    if(e.components?.hlod!==true||!e.asset||e.parent||e.animation||e.animator||e.visible===false)continue;
    const member=defaults(e),key=e.lod?.asset??e.asset;
    if(member.color[3]!==1)continue;
    if(!sources.has(key)){
      const bytes=await readFile(await projectPath(stage,"districts/objects/"+key));
      const info=modelInfo(bytes);
      sources.set(key,info.skins||info.clips||info.hasBlend?null:{bytes,info});
    }
    if(!sources.get(key))continue;
    const cell=JSON.stringify([member.position.map(x=>Math.floor(x/cellSize)),member.color]);
    if(!bins.has(cell))bins.set(cell,[]);
    bins.get(cell).push({member,key});
  }
  for(const bin of bins.values())for(let offset=0;offset<bin.length;offset+=maxMembers){
    const batch=bin.slice(offset,offset+maxMembers);
    if(batch.length<2)continue;
    // A uniform anchor avoids shearing the other members in anchor space.
    const anchor=batch.findIndex(({member:m})=>m.scale.every(s=>s===m.scale[0]));
    if(anchor<0)continue;
    batch.unshift(...batch.splice(anchor,1));
    const unique=[...new Set(batch.map(b=>b.key))];
    const before=unique.reduce((n,k)=>n+sources.get(k).info.primitives,0);
    if(before<2)continue;
    const recipe=hash(JSON.stringify([1,batch]));
    const cache=await projectPath(root,".engine-cache/district-groups/"+recipe+".json");
    let bytes;
    if(await exists(cache)){
      try{
        const saved=JSON.parse(await readFile(cache,"utf8"));
        const data=Buffer.from(saved.data,"base64");
        if(hash(data)===saved.digest)bytes=data;
      }catch(error){if(!(error instanceof SyntaxError||error instanceof TypeError))throw error;}
    }
    if(!bytes){
      const first=batch[0].member;
      const doc=new Document().setLogger(quiet),scene=doc.createScene();
      doc.getRoot().setDefaultScene(scene);
      const inverse=doc.createNode().setScale(first.scale.map(s=>1/s))
        .setRotation(first.rotation.map((x,i)=>i===3?x:-x));
      scene.addChild(inverse);
      const origin=doc.createNode().setTranslation(first.position.map(x=>-x));
      inverse.addChild(origin);
      for(const {member:m,key} of batch){
        const source=await io.readBinary(sources.get(key).bytes);
        const original=source.getRoot().getDefaultScene()??source.getRoot().listScenes()[0];
        if(!original)throw Error("Missing GLB scene for "+m.id);
        const copies=mergeDocuments(doc,source);
        const node=doc.createNode().setTranslation(m.position).setRotation(m.rotation).setScale(m.scale);
        origin.addChild(node);
        for(const child of original.listChildren())node.addChild(copies.get(child));
        for(const s of source.getRoot().listScenes())copies.get(s).dispose();
      }
      // Bake full affine transforms before joining. Decomposing nested
      // non-uniform scales into TRS here would lose shear.
      const baked=doc.createScene();
      scene.traverse(node=>{
        if(!node.getMesh())return;
        const mesh=node.getMesh().clone();
        transformMesh(mesh,node.getWorldMatrix());
        baked.addChild(doc.createNode().setMesh(mesh));
      });
      doc.getRoot().setDefaultScene(baked);
      scene.dispose();
      await doc.transform(prune(),dedup({propertyTypes:[PropertyType.TEXTURE,PropertyType.MATERIAL]}),join(),prune(),unpartition());
      bytes=Buffer.from(await io.writeBinary(doc));
      await atomicWrite(cache,JSON.stringify({digest:hash(bytes),data:bytes.toString("base64")}));
    }
    const info=modelInfo(bytes);
    const originalBytes=unique.reduce((n,k)=>n+sources.get(k).info.geometryUploadEstimateBytes,0);
    if(info.geometryUploadEstimateBytes>originalBytes)continue;
    // Repeated instances already share draws. Avoid replacing those with
    // duplicated geometry unless the number of primitive batches decreases.
    if(!info.triangles||info.primitives>=before)continue;
    groups.push({bytes,unique,size:info.geometryUploadEstimateBytes,distance,hysteresis,
      members:batch.map(b=>b.member),before,after:info.primitives,triangles:info.triangles});
  }
  const accepted=[];
  for(const {bytes,unique,size,...group} of profitableGroups(groups,entities,sources)){
    accepted.push({asset:await store(bytes,".glb"),...group});
  }
  return accepted;
}

// Compare the whole far district. Shared source batches disappear only when
// every visible instance switches. Independent sets must pay for themselves.
export function profitableGroups(groups,entities,sources){
  const covered=new Set(groups.flatMap(g=>g.members.map(m=>m.id)));
  const retained=new Set(entities.filter(e=>e.visible!==false&&!covered.has(e.id))
    .map(e=>e.lod?.asset??e.asset));
  const users=new Map();
  for(const g of groups)for(const key of g.unique){
    if(!users.has(key))users.set(key,[]);
    users.get(key).push(g);
  }
  const seen=new Set(),keep=new Set();
  for(const first of groups){
    if(seen.has(first))continue;
    const queue=[first],component=[];
    let draws=0,bytes=0;
    while(queue.length){
      const g=queue.pop();
      if(seen.has(g))continue;
      seen.add(g);
      component.push(g);
      draws+=g.after;
      bytes+=g.size;
      for(const key of g.unique){
        if(!users.has(key))continue;
        for(const other of users.get(key))queue.push(other);
        users.delete(key);
        if(retained.has(key))continue;
        const {info}=sources.get(key);
        draws-=info.primitives;
        bytes-=info.geometryUploadEstimateBytes;
      }
    }
    if(draws<0&&bytes<=0)for(const g of component)keep.add(g);
  }
  return groups.filter(g=>keep.has(g));
}
