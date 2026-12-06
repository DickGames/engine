// Offline, deterministic two-hemisphere diffuse probes. All transport is linear.
// Only explicitly selected static geometry participates. No textures or skinning.
import {decodeHDR} from "./radiance-hdr.mjs";
import {readFile,stat} from "node:fs/promises";
import {posix} from "node:path";
import {rasterAtlas,shadeAtlas} from "./uv-atlas.mjs";
import {projectPath} from "./files.mjs";

const axes=[0,1,2], zero=[0,0,0], white=[1,1,1];
const add=(a,b)=>axes.map(i=>a[i]+b[i]);
const sub=(a,b)=>axes.map(i=>a[i]-b[i]);
const mul=(a,b)=>axes.map(i=>a[i]*b[i]);
const scale=(a,t)=>a.map(v=>v*t);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>axes.map(i=>a[(i+1)%3]*b[(i+2)%3]-a[(i+2)%3]*b[(i+1)%3]);
const unit=a=>scale(a,1/Math.hypot(...a));
const epsilon=1e-5;

import {transform} from "./spatial.mjs";
function matrix(m,p) {
  return axes.map(i=>m[i]*p[0]+m[i+4]*p[1]+m[i+8]*p[2]+m[i+12]);
}
function triangle(a,b,c,color) {
  const u=sub(b,a),v=sub(c,a),n=cross(u,v);
  if (dot(n,n)<1e-18) return null;
  return {a,u,v,n:unit(n),color:color.map(x=>Math.min(1,Math.max(0,x))),
    lo:axes.map(i=>Math.min(a[i],b[i],c[i])),hi:axes.map(i=>Math.max(a[i],b[i],c[i]))};
}
function tree(items) {
  if (!items.length) return null;
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x);
  for (const t of items) for (const i of axes) {
    lo[i]=Math.min(lo[i],t.lo[i]); hi[i]=Math.max(hi[i],t.hi[i]);
  }
  if (items.length<=8) return {lo,hi,items};
  const size=sub(hi,lo),i=size.indexOf(Math.max(...size));
  items.sort((a,b)=>a.lo[i]+a.hi[i]-b.lo[i]-b.hi[i]);
  const mid=items.length>>1;
  return {lo,hi,left:tree(items.slice(0,mid)),right:tree(items.slice(mid))};
}
function hit(root,p,d,limit=Infinity) {
  let best=null;
  function visit(node) {
    if (!node) return;
    let near=0,far=limit;
    for (const i of axes) {
      if (Math.abs(d[i])<1e-12) {
        if (p[i]<node.lo[i] || p[i]>node.hi[i]) return;
        continue;
      }
      const a=(node.lo[i]-p[i])/d[i],b=(node.hi[i]-p[i])/d[i];
      near=Math.max(near,Math.min(a,b)); far=Math.min(far,Math.max(a,b));
      if (far<near) return;
    }
    if (!node.items) {visit(node.left);visit(node.right);return;}
    for (const t of node.items) {
      const h=cross(d,t.v),det=dot(t.u,h);
      if (Math.abs(det)<1e-12) continue;
      const s=sub(p,t.a),u=dot(s,h)/det;
      if (u<0 || u>1) continue;
      const q=cross(s,t.u),v=dot(d,q)/det;
      if (v<0 || u+v>1) continue;
      const distance=dot(t.v,q)/det;
      if (distance<=epsilon || distance>=limit) continue;
      limit=distance;
      best={p:add(p,scale(d,distance)),n:dot(t.n,d)>0?scale(t.n,-1):t.n,color:t.color};
    }
  }
  visit(root);
  return best;
}

async function geometry(root,entry,entity,entities,dependencies,atlas=false) {
  const chain=[];
  for (let e=entity;e;e=entities.get(e.parent)) {
    if (chain.includes(e)) throw Error("Cyclic probe geometry");
    if (e.body && !["fixed","static"].includes(e.body.kind))
      throw Error("Probe requires static geometry: "+e.id);
    chain.push(e);
  }
  const world=p=>chain.reduce((v,e)=>transform(e,v),p);
  const tint=(entity.color??white).slice(0,3),out=[];
  if (entity.asset) {
    const name=posix.join(posix.dirname(entry),entity.asset);
    if (!name.startsWith("assets/") || !name.endsWith(".glb")) throw Error("Probe requires a project GLB");
    const bytes=await readFile(await projectPath(root,name));
    dependencies?.set(name,bytes);
    const {NodeIO}=await import("@gltf-transform/core");
    const doc=await new NodeIO().readBinary(bytes);
    const scene=doc.getRoot().getDefaultScene()??doc.getRoot().listScenes()[0];
    if (!scene) throw Error("Missing GLB scene: "+name);
    if(atlas&&doc.getRoot().listAnimations().length)throw Error("Animated atlas receiver: "+name);
    scene.traverse(node=>{
      if (node.getSkin()) throw Error("Skinned probe occluder: "+name);
      const m=node.getWorldMatrix();
      for (const primitive of node.getMesh()?.listPrimitives()??[]) {
        if (primitive.getMode()!==4) throw Error("Probe requires triangles: "+name);
        const mat=primitive.getMaterial();
        if(atlas&&(primitive.listTargets().length||mat&&mat.getAlphaMode()!=="OPAQUE"))
          throw Error("Atlas requires opaque static primitives: "+name);
        if (mat && mat.getAlphaMode()!=="OPAQUE") continue;
        const color=mul(tint,mat?.getBaseColorFactor()??white);
        const positions=primitive.getAttribute("POSITION"),indices=primitive.getIndices();
        const vertex=i=>world(matrix(m,positions.getElement(indices?indices.getScalar(i):i,[])));
        const uv=atlas&&primitive.getAttribute("TEXCOORD_1");
        if(atlas&&!uv)throw Error("Missing TEXCOORD_1: "+name);
        for (let i=0;i<(indices??positions).getCount();i+=3){
          const corners=[vertex(i),vertex(i+1),vertex(i+2)];
          const face=triangle(...corners,color);
          if(face&&atlas)face.corners=corners;
          if(face&&atlas)face.uv=[i,i+1,i+2].map(j=>uv.getElement(indices?indices.getScalar(j):j,[]));
          out.push(face);
        }
      }
    });
  } else {
    if ((entity.shape??"box")!=="box") throw Error("Use boxes or GLB for probe geometry: "+entity.id);
    for (const i of axes) for (const sign of [-1,1]) {
      const corner=(a,b)=>{
        const v=[];v[i]=sign/2;v[(i+1)%3]=a/2;v[(i+2)%3]=b/2;
        return world(v);
      };
      const a=corner(-1,-1),b=corner(1,-1),c=corner(1,1),d=corner(-1,1);
      out.push(triangle(a,b,c,tint),triangle(a,c,d,tint));
    }
  }
  return out.filter(Boolean);
}

// Cosine-weighted stratification estimates irradiance divided by pi. Secondary
// rays sample the outside field at a diffuse hit and test direct light visibility.
function direction(i,count,sign) {
  const r=Math.sqrt((i+0.5)/count),angle=i*2.399963229728653;
  return [r*Math.cos(angle),sign*Math.sqrt(1-r*r),r*Math.sin(angle)];
}
function transport(p,samples,lighting,root,panorama) {
  const outside=lighting.environment.outside;
  const sun=unit(lighting.direction??[0.35,0.85,0.5]);
  const sunPower=(lighting.intensity??2.7)*(outside.sun??1);
  const sky=panorama??(d=>{
    if(!outside.sides)return add(scale(outside.sky,(1+d[1])/2),scale(outside.ground,(1-d[1])/2));
    const [x,y,z]=d,s=outside.sides;
    return add(add(scale(s[x<0?1:0],x*x),scale(y<0?outside.ground:outside.sky,y*y)),scale(s[z<0?3:2],z*z));
  });
  function radiance(d,i) {
    const surface=hit(root,p,d);
    if (!surface) return sky(d);
    const {n,color}=surface,origin=add(surface.p,scale(n,epsilon*4));
    const tangent=unit(cross(n,Math.abs(n[1])<0.95?[0,1,0]:[1,0,0]));
    const b=cross(n,tangent);
    const r=direction((i*97)%samples,samples,1);
    const bounce=add(scale(n,r[1]),add(scale(tangent,r[0]),scale(b,r[2])));
    let incoming=hit(root,origin,bounce)?zero:sky(bounce);
    if (dot(n,sun)>0 && !hit(root,origin,sun))
      incoming=add(incoming,scale(white,sunPower*dot(n,sun)/Math.PI));
    for (const lamp of lighting.points??[]) {
      const delta=sub(lamp.position,origin),distance=Math.hypot(...delta);
      if (distance<epsilon || distance>=lamp.range) continue;
      const l=scale(delta,1/distance);
      if (dot(n,l)<=0 || hit(root,origin,l,distance)) continue;
      const attenuation=(1-(distance/lamp.range)**2)**2/(1+distance**2);
      incoming=add(incoming,scale(lamp.color,lamp.intensity*dot(n,l)*attenuation));
    }
    return mul(incoming,color);
  }
  return {radiance,sun,outside};
}
// Order matches the four horizontal faces in the runtime ambient cube.
function horizontal(samples,radiance){
  return [d=>[d[1],d[0],d[2]],d=>[-d[1],d[0],d[2]],
          d=>[d[0],d[2],d[1]],d=>[d[0],d[2],-d[1]]].map(rotate=>{
    let sum=zero;
    for(let i=0;i<samples;i++)sum=add(sum,radiance(rotate(direction(i,samples,1)),i));
    return scale(sum,1/samples);
  });
}
function bake(zone,lighting,root,normalAxis,sky,directional=false) {
  const {position:p,samples=256}=zone.bake;
  const {radiance,sun,outside}=transport(p,samples,lighting,root,sky);
  function integrate(sign) {
    let sum=zero;
    for (let i=0;i<samples;i++) sum=add(sum,radiance(direction(i,samples,sign),i));
    return scale(sum,1/samples);
  }
  if(normalAxis!==undefined){
    const axis="xyz".indexOf(normalAxis.at(-1)),sign=normalAxis.startsWith("-")?-1:1;
    let sum=zero;
    for(let i=0;i<samples;i++){
      const [x,y,z]=direction(i,samples,sign),d=[];
      d[axis]=y;d[(axis+1)%3]=x;d[(axis+2)%3]=z;
      sum=add(sum,radiance(d,i));
    }
    return scale(sum,1/samples);
  }
  return {...(directional?{sides:horizontal(samples,radiance)}:{}),sky:integrate(1),ground:integrate(-1),sun:hit(root,p,sun)?0:outside.sun??1,
    exposure_ev:zone.light.exposure_ev??0};
}

// Offline secondary UV atlas for a single static receiver. Keep its own
// surfaces in the visibility tree so concave parts shadow one another.
export async function bakeMeshAtlas(root,entry,scene,recipe,dependencies,sky){
  const {receiver,resolution,occluders=[],samples=256}=recipe;
  if(!Number.isInteger(samples)||samples<1||samples>4096)throw Error("Invalid atlas sample count");
  const entities=new Map(scene.entities.map(e=>[e.id,e]));
  const mesh=entities.get(receiver);
  if(!mesh?.asset)throw Error("Expected GLB atlas receiver: "+receiver);
  const faces=await geometry(root,entry,mesh,entities,dependencies,true);
  const surfaces=faces.slice();
  for(const id of new Set(occluders)){
    if(id===receiver)continue;
    if(!entities.has(id))throw Error("Unknown atlas occluder: "+id);
    for(const face of await geometry(root,entry,entities.get(id),entities,dependencies))surfaces.push(face);
  }
  const visibility=tree(surfaces);
  return shadeAtlas(faces,resolution,(point,n)=>{
    const origin=add(point,scale(n,epsilon*8));
    const {radiance}=transport(origin,samples,scene.lighting,visibility,sky);
    const t=unit(cross(n,Math.abs(n[1])<.95?[0,1,0]:[1,0,0])),b=cross(n,t);
    let sum=zero;
    for(let i=0;i<samples;i++){
      const [x,y,z]=direction(i,samples,1);
      sum=add(sum,radiance(add(scale(n,y),add(scale(t,x),scale(b,z))),i));
    }
    return scale(sum,1/samples);
  });
}

export async function bakeProbes(root,entry,scene,dependencies) {
  let env=scene.lighting?.environment;
  if (env?.directional===undefined&&!env?.panorama&&!env?.reflection&&!env?.reflections?.length&&!env?.lightmap&&!env?.lightmaps?.length&&!env?.zones?.some(z=>z.bake)) return;
  const entities=new Map(scene.entities.map(e=>[e.id,e])),cache=new Map();
  scene.lighting=structuredClone(scene.lighting);
  env=scene.lighting.environment;
  const trees=new Map(),images=new Map();
  async function loadSky(options){
    const name=options.source;
    if(!name.startsWith("sources/")||name.includes("\\")||posix.normalize(name)!==name)
      throw Error("HDR must stay under project sources/");
    if(!images.has(name)){
      const path=await projectPath(root,name);
      if((await stat(path)).size>160*1024*1024)throw Error("HDR exceeds 160 MiB");
      const bytes=await readFile(path);
      dependencies?.set(name,bytes);
      images.set(name,decodeHDR(bytes));
    }
    return images.get(name)(options);
  }
  const directional=env.directional===true;
  delete env.directional;
  const sharedSky=env.panorama?await loadSky(env.panorama):undefined;
  if(sharedSky){
    env.outside={...env.outside,...sharedSky.hemispheres()};
    if(directional)env.outside.sides=horizontal(4096,sharedSky);
    else delete env.outside.sides;
    delete env.panorama;
  }
  async function geometryTree(ids){
    const key=JSON.stringify(ids);
    if(trees.has(key))return trees.get(key);
    const triangles=[];
    for(const id of ids){
      if(!entities.has(id))throw Error("Unknown probe occluder: "+id);
      if(!cache.has(id))cache.set(id,await geometry(root,entry,entities.get(id),entities,dependencies));
      for(const t of cache.get(id))triangles.push(t);
    }
    const result=tree(triangles);
    trees.set(key,result);
    return result;
  }
  for (const zone of scene.lighting.environment.zones??[]) {
    if (!zone.bake) continue;
    if (zone.bake.position.some((x,i)=>x<zone.min[i] || x>zone.max[i]))
      throw Error("Probe position outside its zone");
    zone.light=bake(zone,scene.lighting,await geometryTree(zone.bake.occluders),undefined,sharedSky,directional);
    delete zone.bake;
  }
  if(env.reflection&&env.reflections?.length)throw Error("Choose reflection or reflections");
  for(const reflection of env.reflection?[env.reflection]:(env.reflections??[])){
    if(axes.some(i=>reflection.position[i]<=reflection.min[i]||reflection.position[i]>=reflection.max[i]))
      throw Error("Reflection probe must be inside its box");
    if(reflection.bake){
      if(reflection.rgb||reflection.scale)throw Error("Choose reflection recipe or baked data");
      const tree=await geometryTree(reflection.bake.occluders);
      const sky=reflection.bake.panorama?await loadSky(reflection.bake.panorama):sharedSky;
      bakeReflection(reflection,scene.lighting,tree,sky);
      delete reflection.bake;
    }else if(!reflection.scale||reflection.rgb?.length!==12*(4*reflection.resolution**2-1))
      throw Error("Incomplete reflection cube");
  }
  const {lightmap,lightmaps=[]}=scene.lighting.environment;
  const receivers=new Set();
  for(const map of lightmap?[lightmap]:lightmaps){
    if(map.receiver){
      if(receivers.has(map.receiver))throw Error("Duplicate atlas receiver: "+map.receiver);
      receivers.add(map.receiver);
      if(!entities.get(map.receiver)?.asset)throw Error("Unknown atlas receiver: "+map.receiver);
      if(map.bake){
        if(map.pixels)throw Error("Choose lightmap recipe or pixels");
        map.pixels=await bakeMeshAtlas(root,entry,scene,{...map.bake,receiver:map.receiver,resolution:map.resolution},dependencies,sharedSky);
        delete map.bake;
      }else{
        const faces=await geometry(root,entry,entities.get(map.receiver),entities,dependencies,true);
        rasterAtlas(faces,map.resolution);
      }
    }
    const n=map.resolution;
    if(!map.bake){
      if(map.pixels?.length!==n*n)throw Error("Lightmap requires a recipe or complete pixels");
      continue;
    }
    if(map.pixels)throw Error("Choose lightmap recipe or pixels");
    const geometryRoot=await geometryTree(map.bake.occluders);
    const axis="xyz".indexOf(map.axis.at(-1)),uv=axes.filter(i=>i!==axis);
    map.pixels=[];
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const position=[...map.origin];
      position[axis]+=(map.axis.startsWith("-")?-1:1)*epsilon*8;
      position[uv[0]]+=map.size[0]*x/(n-1);
      position[uv[1]]+=map.size[1]*y/(n-1);
      map.pixels.push(bake({bake:{position,samples:map.bake.samples}},scene.lighting,geometryRoot,map.axis,sharedSky));
    }
    delete map.bake;
  }
}

// Cube layers follow +X,-X,+Y,-Y,+Z,-Z. Rows run from the top down.
// Integrate a GGX lobe around the reflected direction, with V=N. The sharp
// level supersamples the texel footprint to reduce single-ray aliasing.
function cubeDirection(face,u,v){
  return unit([[1,-v,-u],[-1,-v,u],[u,1,v],[u,-1,-v],[u,-v,1],[-u,-v,-1]][face]);
}
function bakeReflection(probe,lighting,tree,sky){
  const samples=probe.bake.samples??64;
  const {radiance}=transport(probe.position,samples,lighting,tree,sky);
  const values=[];
  let peak=1;
  for(let size=probe.resolution,level=0;size>=1;size/=2,level++){
    const rough=level/Math.log2(probe.resolution),a2=rough**4;
    for(let face=0;face<6;face++)for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const dir=(dx,dy)=>cubeDirection(face,2*(x+dx)/size-1,2*(y+dy)/size-1);
      const n=dir(.5,.5),t=unit(cross(n,Math.abs(n[1])<.95?[0,1,0]:[1,0,0])),b=cross(n,t);
      let sum=zero,weight=0;
      for(let i=0;i<samples;i++){
        const u=(i+.5)/samples,v=(i*.618033988749895)%1;
        let d,w=1;
        if(!level)d=dir(u,v);
        else{
          const c=Math.sqrt((1-u)/(1+(a2-1)*u)),s=Math.sqrt(1-c*c),phi=2*Math.PI*v;
          const h=add(scale(n,c),add(scale(t,s*Math.cos(phi)),scale(b,s*Math.sin(phi))));
          d=sub(scale(h,2*c),n);
          w=dot(n,d);
          if(w<=0)continue;
        }
        sum=add(sum,scale(radiance(d,i),w));weight+=w;
      }
      const color=scale(sum,1/weight);
      peak=Math.max(peak,...color);values.push(...color);
    }
  }
  if(!Number.isFinite(Math.fround(peak)))throw Error("Reflection exceeds float range");
  probe.scale=peak;
  probe.rgb=Buffer.from(values.map(v=>Math.round(255*Math.sqrt(Math.max(0,v)/peak)))).toString("hex");
}

export async function inspectAtlas(root,entry,scene,{receiver,resolution}){
 const env=scene.lighting?.environment;
 const maps=env?.lightmap?[env.lightmap]:env?.lightmaps??[];
 const n=resolution??maps.find(m=>m.receiver===receiver)?.resolution??16;
 if(!Number.isInteger(n)||n<2||n>16)throw Error("Expected atlas resolution 2..16");
 const entities=new Map(scene.entities.map(e=>[e.id,e])),mesh=entities.get(receiver);
 if(!mesh?.asset)throw Error("Expected GLB atlas receiver: "+receiver);
 const faces=await geometry(root,entry,mesh,entities,undefined,true);
 const {atlasQuality}=await import("./uv-atlas.mjs");
 return {receiver,...atlasQuality(faces,n)};
}
