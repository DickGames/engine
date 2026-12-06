// Recompute the visual comparison from the first pass and timings from every pass.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {summarize} from '../../crowd-runner.mjs'
const sharp=createRequire(new URL('../../../tools/package.json',import.meta.url))('sharp')
const dir=process.argv[2],report=JSON.parse(await readFile(join(dir,'runs.json')))
const names=['engine','pc','godot'],counts=[1,30,100],phases=[0,.45,.7],sheet=[]
for(const file of ['index.html','grid.gd','../../../examples/switchpost/assets/surveyor.glb']){
 const bytes=await readFile(resolve(import.meta.dirname,file))
 assert.equal(createHash('sha256').update(bytes).digest('hex'),report.hashes[file.split('/').pop()])
}
function overlap(a,b){
 let union=0,intersection=0
 for(let i=0;i<a.length;i++){
   union+=a[i]|b[i]
   intersection+=a[i]&b[i]
 }
 return intersection/union
}
const repeats=report.samples.length/9
assert.ok(Number.isInteger(repeats)&&repeats>0)
const summary=[]
for(const n of counts){
 let reference
 for(const [row,name] of names.entries()){
   const runs=report.samples.filter(s=>s.name===name&&s.n===n)
   assert.deepEqual(runs.map(s=>s.repeat),Array.from({length:repeats},(_,i)=>i))
   const stats=runs.map(s=>{
     assert.ok(s.minimum.length===2&&Math.min(...s.minimum)>=3)
     assert.equal(s.intervals.length,120)
     assert.ok(s.intervals.every(t=>Number.isFinite(t)&&t>0))
     return summarize(s.intervals)
   })
   const median=k=>{
     const v=stats.map(s=>s[k]).sort((a,b)=>a-b)
     return +((v[Math.floor((repeats-1)/2)]+v[Math.floor(repeats/2)])/2).toFixed(2)
   }
   const masks=[]
   for(const [col,t] of phases.entries()){
     const image=sharp(join(dir,name+'-'+n+'-'+t+'.png'))
     const {width,height}=await image.metadata()
     assert.deepEqual([width,height],[960,540])
     if(n===1)sheet.push({input:await image.clone().extract({left:270,top:110,width:420,height:420}).resize(252).png().toBuffer(),left:col*252,top:row*252})
     const rgb=await image.removeAlpha().raw().toBuffer()
     // Each renderer clears to a different solid color. Some dark clothing
     // differs from that color by just two levels. Use exact background equality.
     const mask=new Uint8Array(width*height)
     let gold=0
     for(let i=0;i<mask.length;i++){
       const r=rgb[3*i],g=rgb[3*i+1],b=rgb[3*i+2]
       mask[i]=Number(r!==rgb[0]||g!==rgb[1]||b!==rgb[2])
       if(r>b+30&&g>b+10)gold++
     }
     assert.ok(gold>20,name+' lost vertex colors')
     masks.push(mask)
   }
   reference??=masks
   const iou=masks.map((mask,i)=>{
     const scores=reference.map(other=>overlap(mask,other))
     assert.ok(scores[i]>.97&&scores.every((s,j)=>j===i||s<scores[i]),name+' phase '+i+' '+scores)
     return +scores[i].toFixed(6)
   })
   summary.push({name,n,repeats,p95:median('p95'),p99:median('p99'),iou})
 }
}
await sharp({create:{width:756,height:756,channels:3,background:'white'}}).composite(sheet).png().toFile(join(dir,'poses.png'))
console.log(JSON.stringify(summary,null,2))
