// Run on daylight --shared-hdr --directional. Follow a sphere through a zone.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
await mkdir(out,{recursive:true});
const site=await serve(dist);
let browser;
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const reports=[];
 for(const gl of [true,false]){
  const page=await browser.newPage();
  await page.goto(site.url+"/scene.json");
  const {frames,...report}=await page.evaluate(async gl=>{
   const vm=await import("/game_viewer.js");await vm.default();
   const canvas=document.createElement("canvas");canvas.width=canvas.height=320;
   const viewer=await vm.Viewer.createSampled(canvas,gl,1);
   const ctx=document.createElement("canvas").getContext("2d");
   ctx.canvas.width=ctx.canvas.height=320;
   const env=(await (await fetch("/scene.json")).json()).lighting.environment;
   const dark=[0,0,0],red=[1,0,0],blue=[0,0,1];
   const light=sides=>({sky:dark,ground:dark,sides});
   const control={outside:light([red,blue,red,blue]),zones:[
    {min:[0,0,-2],max:[3,2,2],fade:2,light:light([blue,red,blue,red])}]};
   function draw(environment,x,z=0,angle=0){
    viewer.render(JSON.stringify({camera:{eye:[x+2*Math.sin(angle),1,z+2*Math.cos(angle)],target:[x,1,z],fov:35},
     lighting:{direction:[0,1,0],intensity:0,shadows:false,environment},
     entities:[{id:"actor",shape:"sphere",color:environment===env?[.18,.18,.18,1]:[1,1,1,1],position:[x,1,z]}]}),0);
    ctx.drawImage(canvas,0,0);
    return [...ctx.getImageData(160,160,1,1).data].slice(0,3);
   }
   const ramp=Array.from({length:21},(_,i)=>draw(control,-2+i/10));
   const reverse=draw(control,-2,0,Math.PI);
   const frames={},door=[];
   for(let i=0;i<=10;i++){
    door.push(draw(env,0,-.35+.09*i));
    if(i%5===0)frames[i]=ctx.canvas.toDataURL().split(",")[1];
   }
   const turn=[0,1,2,3].map(i=>draw(env,0,3,i*Math.PI/2));
   return {frames,ramp,reverse,door,turn};
  },gl);
  const name=gl?"webgl2":"webgpu";
  for(const [i,png] of Object.entries(frames))await writeFile(join(out,name+"-"+i+".png"),Buffer.from(png,"base64"));
  console.log(name,JSON.stringify(report));
  const {ramp,reverse,turn,door}=report;
  assert.ok(ramp[0][0]>100&&reverse[2]>100&&ramp[20][2]>100);
  assert.ok(Math.abs(ramp[10][0]-ramp[10][2])<=4);
  for(let i=1;i<ramp.length;i++)assert.ok(ramp[i][0]<=ramp[i-1][0]+1&&ramp[i][2]>=ramp[i-1][2]-1);
  assert.ok(new Set(door.map(String)).size>=8);
  assert.ok(Math.max(...turn.map(p=>p[0]))-Math.min(...turn.map(p=>p[0]))>20);
  reports.push(report);
  await page.close();
 }
 for(const key of ["ramp","reverse","door","turn"])reports[0][key].flat().forEach((v,i)=>
  assert.ok(Math.abs(v-reports[1][key].flat()[i])<=4));
 await writeFile(join(out,"results.json"),JSON.stringify({browser:browser.version(),webgl2:reports[0],webgpu:reports[1]})+"\n");
}finally{await browser?.close();await site.stop()}
