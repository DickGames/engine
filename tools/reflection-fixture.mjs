// Two otherwise identical metallic spheres for the public daylight fixture.
import {Document,NodeIO} from "@gltf-transform/core";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
export async function addReflections(root,scene,occluders){
 await mkdir(join(root,"assets"),{recursive:true});
 scene.entities=scene.entities.filter(e=>e.id!=="ceramic");
 scene.lighting.environment.contacts=scene.lighting.environment.contacts.filter(c=>c.entity!=="ceramic");
 scene.lighting.environment.reflection={
  position:[1.55,1.14,-2],min:[-2.9,.04,-4.4],max:[2.9,3.1,.4],fade:.25,
  resolution:32,bake:{occluders,samples:64}
 };
 const normals=[],indices=[];
 const rows=32,cols=64;
 for(let i=0;i<=rows;i++)for(let j=0;j<=cols;j++){
  const a=Math.PI*i/rows,b=2*Math.PI*j/cols;
  normals.push(Math.sin(a)*Math.cos(b),Math.cos(a),Math.sin(a)*Math.sin(b));
  if(i<rows&&j<cols){
   const k=i*(cols+1)+j,l=k+cols+1;
   if(i)indices.push(k,k+1,l);
   if(i<rows-1)indices.push(k+1,l+1,l);
  }
 }
 for(const [id,x,roughness] of [["polished",1.2,.09],["brushed",1.9,.68]]){
  const doc=new Document(),buffer=doc.createBuffer();
  const attr=(type,array)=>doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const material=doc.createMaterial().setMetallicFactor(1).setRoughnessFactor(roughness);
  const primitive=doc.createPrimitive().setMaterial(material)
   .setAttribute("POSITION",attr("VEC3",Float32Array.from(normals,v=>v*.28)))
   .setAttribute("NORMAL",attr("VEC3",Float32Array.from(normals)))
   .setIndices(attr("SCALAR",Uint16Array.from(indices)));
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)));
  const asset="assets/"+id+".glb";
  await new NodeIO().write(join(root,asset),doc);
  scene.entities.push({id,shape:"mesh",asset,position:[x,1.135,-2]});
 }
}
