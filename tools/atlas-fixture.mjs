import {Document,NodeIO} from "@gltf-transform/core";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
export async function atlasFixture(root,scene){
 const doc=new Document(),buffer=doc.createBuffer();
 const attr=(type,data)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(data));
 const mesh=doc.createMesh();
 for(const side of [-1,1]){
  const x=side*.42,z=.18;
  const points=[[0,-.42,0],[x,-.42,z],[x,.42,z],[0,.42,0]];
  const order=side>0?[0,1,2,0,2,3]:[0,2,1,0,3,2];
  mesh.addPrimitive(doc.createPrimitive().setMaterial(doc.createMaterial().setMetallicFactor(0))
   .setAttribute("POSITION",attr("VEC3",order.flatMap(i=>points[i])))
   .setAttribute("TEXCOORD_0",attr("VEC2",order.flatMap(()=>[0,0])))
   .setAttribute("TEXCOORD_1",attr("VEC2",order.flatMap(i=>[.5+points[i][0],.5+points[i][1]]))));
 }
 doc.createScene().addChild(doc.createNode().setMesh(mesh));
 await mkdir(join(root,"assets"),{recursive:true});
 await new NodeIO().write(join(root,"assets/fold.glb"),doc);
 scene.lighting={direction:[0,1,0],intensity:0,shadows:false,environment:{
  outside:{sky:[1,1,1],ground:[1,1,1]},lightmaps:[]}};
 for(const [id,x] of [["left",-0.55],["right",.55]]){
  scene.entities.push({id,shape:"mesh",asset:"assets/fold.glb",position:[x,2,-1]});
  scene.lighting.environment.lightmaps.push({receiver:id,resolution:16,bake:{occluders:["shade"],samples:128}});
 }
 // A dark overhang shades the upper half of just the left panel.
 scene.entities.push({id:"shade",position:[-.55,2.46,-.5],scale:[.95,.04,1.1],color:[0,0,0,1]});
}
