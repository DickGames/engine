import {Document,NodeIO} from "@gltf-transform/core";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";
export async function atlasFixture(root,scene,dense=false){
 const doc=new Document(),buffer=doc.createBuffer();
 const attr=(type,data)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(data));
 const mesh=doc.createMesh();
 if(dense){
  // Nine independent relief tiles. Each occupies four texels with a two-texel gutter.
  const positions=[],uv=[],indices=[],steps=12;
  for(let row=0;row<3;row++)for(let col=0;col<3;col++){
   const start=positions.length/3;
   for(let j=0;j<=steps;j++)for(let i=0;i<=steps;i++){
    const u=i/steps,v=j/steps;
    const z=.04+.065*Math.sin(Math.PI*u)*Math.sin(Math.PI*v)
      +.012*Math.sin(4*Math.PI*u)*Math.sin(2*Math.PI*v);
    positions.push((col-1)*.28+(u-.5)*.275,(row-1)*.28+(v-.5)*.275,z);
    uv.push((col*6+4*u)/16,(row*6+4*v)/16);
    if(i<steps&&j<steps){
     const a=start+j*(steps+1)+i,b=a+steps+1;
     indices.push(a,a+1,b,b,a+1,b+1);
    }
   }
  }
  mesh.addPrimitive(doc.createPrimitive().setMaterial(doc.createMaterial().setMetallicFactor(0))
   .setIndices(doc.createAccessor().setBuffer(buffer).setType("SCALAR").setArray(new Uint16Array(indices)))
   .setAttribute("POSITION",attr("VEC3",positions))
   .setAttribute("TEXCOORD_0",attr("VEC2",uv.map(()=>0)))
   .setAttribute("TEXCOORD_1",attr("VEC2",uv)));
 }else for(const side of [-1,1]){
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
