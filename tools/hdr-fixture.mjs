import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
// Synthetic studio panorama with a bright window and a warm side wall.
export function studioHDR(){
 const w=64,h=32,bytes=[];
 for(let y=0;y<h;y++){
  const row=Array.from({length:w},(_,x)=>{
   if(Math.abs(x-32)<6&&y>5&&y<19)return [240,224,192,132];
   if(x>42&&y<22)return [200,64,32,129];
   return y<16?[80,128,200,128]:[44,48,54,127];
  });
  bytes.push(2,2,0,w);
  for(let c=0;c<4;c++){
   const values=row.map(p=>p[c]);
   if(values.every(v=>v===values[0]))bytes.push(128+w,values[0]);
   else bytes.push(w,...values);
  }
 }
 return Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 32 +X 64\n"),Buffer.from(bytes)]);
}
export async function addHDR(root,scene){
 await mkdir(join(root,"sources"),{recursive:true});
 await writeFile(join(root,"sources/studio.hdr"),studioHDR());
 scene.lighting.environment.reflection.bake={occluders:[],samples:64,
  panorama:{source:"sources/studio.hdr",yawDegrees:15,exposureEV:-1}};
}

export async function addSharedHDR(root,scene){
 await mkdir(join(root,"sources"),{recursive:true});
 await writeFile(join(root,"sources/studio.hdr"),studioHDR());
 scene.lighting.environment.panorama={source:"sources/studio.hdr",yawDegrees:30,exposureEV:-1};
}
