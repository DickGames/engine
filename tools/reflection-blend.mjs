// Run against the daylight fixture with --reflection-pair.
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const site=await serve(process.argv[2]);
let browser;
try {
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const reports=[];
 for(const gl of [true,false]){
  const page=await browser.newPage();
  await page.goto(site.url+"/scene.json");
  const report=await page.evaluate(async gl=>{
   const vm=await import("/game_viewer.js");
   await vm.default();
   const canvas=document.createElement("canvas");
   canvas.width=canvas.height=128;
   const viewer=await vm.Viewer.createSampled(canvas,gl,1);
   viewer.install_glb("ball",new Uint8Array(await (await fetch("/assets/polished.glb")).arrayBuffer()));
   const ctx=document.createElement("canvas").getContext("2d");
   const cube=(x,resolution,color)=>({position:[x,1,0],min:[x-2.5,-2,-3],max:[x+2.5,4,3],
    fade:2,resolution,scale:1,rgb:color.repeat(2*(4*resolution**2-1))});
   const a=cube(-1.5,4,"ff0000"),b=cube(1.5,8,"0000ff");
   function sample(x,reflections,z=0){
    viewer.render(JSON.stringify({camera:{eye:[x,1,z-2],target:[x,1,z],fov:40},
     lighting:{direction:[0,1,0],intensity:0,shadows:false,
      environment:{outside:{sky:[0,0,0],ground:[0,0,0]},zones:[],reflections}},
     entities:[{id:"ball",asset:"ball",shape:"mesh",position:[x,1,z]}]}),0);
    ctx.drawImage(canvas,0,0);
    return [...ctx.getImageData(64,64,1,1).data].slice(0,3);
   }
   const ramp=Array.from({length:21},(_,i)=>sample((i-10)/10,[a,b]));
   const baked=(await (await fetch("/scene.json")).json()).lighting.environment.reflections;
   return {ramp,reversed:sample(0,[b,a]),single:sample(-1,[a]),double:sample(-1,[a,a]),
    doorway:Array.from({length:11},(_,i)=>sample(0,baked,.28+i/10))};
  },gl);
  console.error(JSON.stringify(report));
  const {ramp,reversed,single,double,doorway}=report;
  assert.deepEqual(reversed,ramp[10]);
  assert.deepEqual(single,double);
  assert.ok(ramp[0][0]>80&&ramp[20][2]>80&&Math.abs(reversed[0]-reversed[2])<=2);
  for(let i=1;i<ramp.length;i++){
   assert.ok(ramp[i][0]<=ramp[i-1][0]+1&&ramp[i][2]>=ramp[i-1][2]-1);
  }
  assert.ok(new Set(doorway.map(String)).size>3);
  reports.push(report);
  await page.close();
 }
 for(const key of ["ramp","doorway"])reports[0][key].flat().forEach((v,i)=>
  assert.ok(Math.abs(v-reports[1][key].flat()[i])<=4));
 console.log(JSON.stringify({browser:browser.version(),webgl2:reports[0],webgpu:reports[1]}));
}finally{await browser?.close();await site.stop()}
