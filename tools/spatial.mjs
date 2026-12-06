import {readFile} from "node:fs/promises";
import {posix} from "node:path";
import {projectPath} from "./files.mjs";

const axes=[0,1,2],zero=[0,0,0],unit=[1,1,1];
const vec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const add=(a,b)=>axes.map(i=>a[i]+b[i]);
const cross=(a,b)=>axes.map(i=>a[(i+1)%3]*b[(i+2)%3]-a[(i+2)%3]*b[(i+1)%3]);
export function transform(entity,p){
  const v=axes.map(i=>p[i]*(entity.scale??unit)[i]);
  const q=entity.rotation??[0,0,0,1];
  const t=cross(q,v).map(x=>2*x),u=cross(q,t);
  return axes.map(i=>(entity.position??zero)[i]+v[i]+q[3]*t[i]+u[i]);
}
const cube={min:[-.5,-.5,-.5],max:[.5,.5,.5]};
function bounds(box,chain){
  const min=unit.map(()=>Infinity),max=unit.map(()=>-Infinity);
  for(let mask=0;mask<8;mask++){
    const corner=axes.map(i=>(mask&(1<<i)?box.max:box.min)[i]);
    const p=chain.reduce((v,e)=>transform(e,v),corner);
    for(const i of axes){min[i]=Math.min(min[i],p[i]);max[i]=Math.max(max[i],p[i]);}
  }
  if(!vec(min)||!vec(max))throw Error("Invalid geometry bounds");
  return {min,max};
}
async function model(root,path,asset,cache){
  const name=posix.join(posix.dirname(path),asset);
  if(!name.startsWith("assets/")||!name.endsWith(".glb"))throw Error("Expected project GLB");
  if(!cache.has(name)){
    const {NodeIO,getBounds}=await import("@gltf-transform/core");
    const doc=await new NodeIO().readBinary(await readFile(await projectPath(root,name)));
    const source=doc.getRoot().getDefaultScene()??doc.getRoot().listScenes()[0];
    if(!source)throw Error("Missing model scene: "+name);
    cache.set(name,{source,bounds:getBounds(source),animated:!!(doc.getRoot().listAnimations().length||doc.getRoot().listSkins().length)});
  }
  return cache.get(name);
}
async function footprintOf(root,path,item,offset,inverse,cache){
  const pose={...item,position:offset};
  const project=p=>transform(inverse,transform(pose,p));
  if(!item.asset&&item.shape==="sphere"){
    const centre=project(zero);
    const basis=axes.map(i=>project(axes.map(j=>i===j ? .5 : 0)));
    const extent=axes.map(i=>Math.hypot(...basis.map(v=>v[i]-centre[i])));
    return {min:axes.map(i=>centre[i]-extent[i]),max:add(centre,extent)};
  }
  if(!item.asset)return bounds(cube,[pose,inverse]);
  const geometry=await model(root,path,item.asset,cache);
  if(geometry.animated)throw Error("onTop requires a rigid model");
  const min=unit.map(()=>Infinity),max=unit.map(()=>-Infinity);
  geometry.source.traverse(node=>{
    const m=node.getWorldMatrix();
    for(const primitive of node.getMesh()?.listPrimitives()??[]){
      const positions=primitive.getAttribute("POSITION"),indices=primitive.getIndices();
      for(let i=0;i<(indices??positions).getCount();i++){
        const v=positions.getElement(indices?indices.getScalar(i):i,[]);
        const point=project(axes.map(j=>m[j]*v[0]+m[j+4]*v[1]+m[j+8]*v[2]+m[j+12]));
        for(const j of axes){min[j]=Math.min(min[j],point[j]);max[j]=Math.max(max[j],point[j]);}
      }
    }
  });
  if(!vec(min)||!vec(max))throw Error("Missing rigid geometry");
  return {min,max};
}

async function measure(root,path,scene){
  const entities=new Map((scene.entities??[]).map(e=>[e.id,e])),models=new Map(),matches=[];
  for(const e of entities.values()){
    const chain=[];
    for(let p=e;p;p=entities.get(p.parent)){
      if(chain.includes(p)||p.parent&&!entities.has(p.parent))throw Error("Invalid hierarchy at "+p.id);
      chain.push(p);
    }
    const local=e.asset?(await model(root,path,e.asset,models)).bounds:cube;
    const box=bounds(local,chain);
    matches.push({id:e.id,bounds:box,visible:chain.every(p=>p.visible!==false),asset:e.asset??null,body:e.body?.kind??null});
  }
  return matches;
}

export async function inspectArea(root,path,scene,area,limit=100,near){
  if(!Number.isInteger(limit)||limit<1||limit>500)throw Error("Expected limit 1..500");
  if(area!==undefined&&(!vec(area?.min)||!vec(area.max)||axes.some(i=>area.min[i]>area.max[i])))
    throw Error("Expected ordered XYZ min/max");
  const all=await measure(root,path,scene);
  const reference=near===undefined?undefined:all.find(e=>e.id===near);
  if(near!==undefined&&!reference)throw Error("Unknown spatial reference "+near);
  const matches=[];
  for(const e of all){
    const b=e.bounds;
    if(e===reference||area&&axes.some(i=>b.max[i]<area.min[i]||b.min[i]>area.max[i]))continue;
    if(reference){
      const a=reference.bounds;
      const gaps=axes.map(i=>Math.max(a.min[i]-b.max[i],b.min[i]-a.max[i]));
      e.boundsDistance=Math.hypot(...gaps.map(v=>Math.max(0,v)));
      e.boundsOverlap=gaps.every(v=>v< -1e-6);
      e.possibleSupport=Math.abs(a.min[1]-b.max[1])<=1e-5&&gaps[0]<=0&&gaps[2]<=0;
    }
    matches.push(e);
  }
  if(reference)matches.sort((a,b)=>a.boundsDistance-b.boundsDistance);
  return {reference,total:matches.length,matches:matches.slice(0,limit),truncated:matches.length>limit};

}

function instance(scene,id){
  const item=scene.instances?.find(x=>x.id===id);
  if(!item)throw Error("Unknown instance "+id);
  return item;
}
export async function spatialEdit(scene,op,root,path,cache){
  if(op.op==="repeat"){
    const source=instance(scene,op.id);
    if(!vec(op.step)||!Array.isArray(op.ids)||!op.ids.length||op.ids.length>256)
      throw Error("Expected step and 1..256 new instance IDs");
    const used=new Set(scene.instances.map(x=>x.id));
    for(const [i,id] of op.ids.entries()){
      if(typeof id!=="string"||!id||used.has(id))throw Error("Invalid or duplicate instance ID");
      used.add(id);
      scene.instances.push({...structuredClone(source),id,
        position:add(source.position??zero,op.step.map(v=>v*(i+1)))});
    }
    return true;
  }
  if(op.op==="override"||op.op==="revert"){
    const target=instance(scene,op.id);
    if(typeof op.entity!=="string"||!op.entity)throw Error("Expected local entity ID");
    const patches=new Map(Object.entries(target.overrides??{}));
    if(op.op==="revert"){
      if(!patches.delete(op.entity))throw Error("No override for "+op.entity);
    }else{
      if(!op.values||typeof op.values!=="object"||Array.isArray(op.values)||Object.hasOwn(op.values,"id"))
        throw Error("Expected override fields preserving ID");
      patches.set(op.entity,{...patches.get(op.entity),...op.values});
    }
    if(patches.size)target.overrides=Object.fromEntries(patches);
    else delete target.overrides;
    return true;
  }
  if(!["relative","onTop"].includes(op.op))return false;
  const item=scene.entities.find(e=>e.id===op.id),anchor=scene.entities.find(e=>e.id===op.anchor);
  const offset=op.offset??zero;
  if(!item||!anchor||item===anchor||item.parent||anchor.parent||!vec(offset))
    throw Error("Expected two distinct root entities and an XYZ offset");
  const position=add(anchor.position??zero,offset);
  if(op.op==="onTop"){
    if(anchor.asset||(anchor.shape??"box")!=="box"||offset[1]!==0)
      throw Error("onTop requires a horizontal box, rigid item and zero vertical offset");
    const [x,y,z,w]=anchor.rotation??[0,0,0,1];
    if(Math.abs(x)+Math.abs(z)>1e-7)throw Error("Tilted support");
    const base=anchor.scale??unit;
    const inverse={rotation:[0,-y,0,w]};
    const footprint=await footprintOf(root,path,item,offset,inverse,cache);
    if([0,2].some(i=>Math.max(Math.abs(footprint.min[i]),Math.abs(footprint.max[i]))>base[i]/2+1e-6))
      throw Error("Item overhangs support "+anchor.id);
    position[1]+=base[1]/2-footprint.min[1];
  }
  item.position=position;
  return true;
}

// Search translations only. Preserve the relative positions of grouped parts.
export async function placement(root,path,scene,request){
  const {ids,floor,reserved=[],step=.1,radius=3,gap=.05}=request??{};
  if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.includes(floor)
    ||![step,radius,gap].every(Number.isFinite)||step<=0||radius<0||gap<0||radius/step>100)
    throw Error("Expected distinct moving IDs, separate floor, nonnegative gap and radius up to 100 steps");
  if(!Array.isArray(reserved)||reserved.some(b=>!vec(b?.min)||!vec(b.max)||axes.some(i=>b.min[i]>b.max[i])))
    throw Error("Expected reserved XYZ boxes");
  const support=scene.entities.find(e=>e.id===floor);
  if(!support||support.parent||support.asset||(support.shape??"box")!=="box"||
    support.rotation?.slice(0,3).some(v=>Math.abs(v)>1e-7))
    throw Error("Expected an axis-aligned root floor box");
  const all=await measure(root,path,scene);
  const corridor=request.route===undefined?null:sweep(all,request.route);
  if(corridor&&ids.includes(request.route.actor))throw Error("Cannot move route actor");
  const base=all.find(e=>e.id===floor).bounds;
  const group=new Set(ids);
  if(request.clearRoute!==undefined&&typeof request.clearRoute!=="boolean")
    throw Error("Expected boolean clearRoute");
  if(request.clearRoute&&!corridor)throw Error("clearRoute requires a route");
  const moving=all.filter(e=>group.has(e.id)).map(e=>e.bounds);
  if(moving.length!==ids.length)throw Error("Unknown moving ID");
  if(Math.abs(Math.min(...moving.map(b=>b.min[1]))-base.max[1])>1e-5)
    throw Error("Group must rest at floor height");
  if(request.clearRoute){
    const blockers=all.filter(e=>!group.has(e.id)&&e.id!==request.route.actor&&corridor.first(e.bounds))
      .map(e=>e.id);
    if(blockers.length)return {found:false,blockers};
  }
  const obstacles=all.filter(e=>!group.has(e.id)&&e.id!==floor).map(e=>e.bounds).concat(reserved);
  const candidates=[],n=Math.floor(radius/step+1e-9);
  for(let x=-n;x<=n;x++)for(let z=-n;z<=n;z++){
    const distance=Math.hypot(x,z)*step;
    if(distance<=radius+1e-9)candidates.push({offset:[x*step,0,z*step],distance});
  }
  candidates.sort((a,b)=>a.distance-b.distance);
  for(const candidate of candidates){
    const d=candidate.offset;
    const fits=moving.every(b=>!corridor?.first(b,d,gap)&&[0,2].every(i=>b.min[i]+d[i]>=base.min[i]-1e-6&&b.max[i]+d[i]<=base.max[i]+1e-6)
      &&!obstacles.some(o=>axes.every(i=>{
        const pad=i===1?0:gap;
        return b.min[i]+d[i]<o.max[i]+pad-1e-6&&b.max[i]+d[i]>o.min[i]-pad+1e-6;
      })));
    if(fits)return {found:true,...candidate};
  }
  return {found:false};
}

// Sweep the actor's authored world box from its current centre through
// successive centre targets. Open intervals allow tangency with the floor.
function sweep(all,route){
  const {actor,targets,margin=0}=route??{};
  const box=all.find(e=>e.id===actor)?.bounds;
  if(!box||!Array.isArray(targets)||!targets.length||targets.length>512||
     !targets.every(vec)||!Number.isFinite(margin)||margin<0)
    throw Error("Expected actor ID, 1..512 world XYZ centre targets and nonnegative margin");
  const start=axes.map(i=>(box.max[i]+box.min[i])/2);
  const half=axes.map(i=>(box.max[i]-box.min[i])/2+(i===1?0:margin));
  const points=[start,...targets];
  const segments=targets.map((end,index)=>{
    const from=points[index],delta=axes.map(i=>end[i]-from[i]);
    return {from,delta,length:Math.hypot(...delta)};
  });
  function first(bounds,offset=zero,gap=0){
    let distance=0;
    for(const [segment,{from,delta,length}] of segments.entries()){
      let enter=0,exit=1;
      for(const i of axes){
        const pad=half[i]+(i===1?0:gap)-1e-7;
        const lo=bounds.min[i]+offset[i]-pad-from[i];
        const hi=bounds.max[i]+offset[i]+pad-from[i];
        if(lo>=hi){exit=-1;break;}
        if(delta[i]===0){
          if(lo>=0||hi<=0){exit=-1;break;}
        }else{
          const a=lo/delta[i],b=hi/delta[i];
          enter=Math.max(enter,Math.min(a,b));
          exit=Math.min(exit,Math.max(a,b));
        }
      }
      if(enter<exit)return {segment,distance:distance+enter*length,
        centre:axes.map(i=>from[i]+enter*delta[i])};
      distance+=length;
    }
    return null;
  }
  return {points,first};
}

export async function inspectPath(root,path,scene,route){
  const all=await measure(root,path,scene);
  const {points,first}=sweep(all,route);
  const matches=[];
  for(const e of all){
    if(e.id===route.actor)continue;
    const hit=first(e.bounds);
    if(hit)matches.push({...e,...hit});
  }
  matches.sort((a,b)=>a.distance-b.distance);
  return {points,matches};
}

// Only root poses change. Moving a parent implicitly moves all descendants,
// so the collision proposal must have included those descendants as well.
export function placementEdit(source,scene,ids,offset){
  const selected=new Set(ids);
  const local=new Set((source.entities??[]).map(e=>e.id));
  const operations=[];
  for(const e of scene.entities){
    if(e.parent){
      if(selected.has(e.id)!==selected.has(e.parent))
        throw Error("Select the full moving hierarchy including "+e.id+" and "+e.parent);
      continue;
    }
    if(!selected.has(e.id))continue;
    const position=add(e.position??zero,offset);
    if(local.has(e.id)){
      operations.push({op:"patch",id:e.id,values:{position}});
      continue;
    }
    const owners=(source.instances??[]).filter(i=>e.id.startsWith(i.id+"/"));
    if(owners.length!==1)throw Error("Ambiguous placement owner for "+e.id);
    const owner=owners[0],q=owner.rotation??[0,0,0,1];
    const inverse=[-q[0],-q[1],-q[2],q[3]];
    const delta=axes.map(i=>position[i]-(owner.position??zero)[i]);
    const pose=transform({rotation:inverse},delta).map(v=>v/(owner.scale??1));
    operations.push({op:"override",id:owner.id,entity:e.id.slice(owner.id.length+1),values:{position:pose}});
  }
  return operations;
}

// Check the actual composed result, including other edits in the same batch.
// A zero-radius search checks the proposed location without silently moving it.
export async function verifyPlacement(root,path,scene,request){
  if(request===undefined)return;
  if(!request||typeof request!=="object"||Array.isArray(request))
    throw Error("Expected placement constraints");
  const result=await placement(root,path,scene,{...request,radius:0});
  if(!result.found)
    throw Error("Placement conflict in "+path+(result.blockers?" (route blocked by "+result.blockers.join(", ")+")":"")+". Inspect the scene again before applying.");
}
