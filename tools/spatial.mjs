import {readFile} from "node:fs/promises";
import {posix} from "node:path";
import {projectPath} from "./files.mjs";

import * as core from "./spatial-core.mjs";
export {transform,placementEdit} from "./spatial-core.mjs";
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

const loader=root=>(path,asset,cache)=>model(root,path,asset,cache);
export const inspectArea=(root,...args)=>core.inspectArea(loader(root),...args);
export const inspectPath=(root,...args)=>core.inspectPath(loader(root),...args);
export const placement=(root,...args)=>core.placement(loader(root),...args);
export const verifyPlacement=(root,...args)=>core.verifyPlacement(loader(root),...args);
export const spatialEdit=(scene,op,root,...args)=>core.spatialEdit(scene,op,loader(root),...args);
