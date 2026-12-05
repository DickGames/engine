import {NodeIO} from "@gltf-transform/core";
import {getBounds,mergeDocuments,unpartition} from "@gltf-transform/functions";
import {arrange} from "./layout.mjs";

// Self-contained, uncompressed GLBs, one scene each. Derive colliders from
// transformed geometry, placing the bottom centre at the selected floor point.
export async function furnish(base, spec, floor=0){
  const io=new NodeIO();
  async function read(path){
    const doc=await io.read(path);
    if(doc.getRoot().listScenes().length!==1 || doc.getRoot().listExtensionsUsed().length)
      throw Error("Expected one plain glTF scene: "+path);
    return doc;
  }
  const doc=await read(base), scene=doc.getRoot().listScenes()[0], models=new Map();
  const items=[];
  for(const item of spec.items){
    const model=await read(item.file);
    const {min,max}=getBounds(model.getRoot().listScenes()[0]);
    const half=[0,2].map(i=>(max[i]-min[i])/2);
    models.set(item.id,{model,offset:[-(max[0]+min[0])/2,floor-min[1],-(max[2]+min[2])/2]});
    items.push({...item,half});
  }
  const report=arrange({...spec,items});
  if(!report.ok)return {report};
  for(const {id,center:[x,z]} of report.placed){
    const {model,offset:[dx,y,dz]}=models.get(id);
    const imported=mergeDocuments(doc,model).get(model.getRoot().listScenes()[0]);
    const node=doc.createNode(id).setTranslation([x+dx,y,z+dz]);
    for(const child of imported.listChildren())node.addChild(child);
    imported.dispose();
    scene.addChild(node);
  }
  await doc.transform(unpartition());
  return {report,glb:await io.writeBinary(doc)};
}
