// Reproduce the contact sheet and reject incomplete or mixed benchmark series.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {cameras} from './scene.mjs'
const sharp=createRequire(new URL('../../../tools/package.json',import.meta.url))('sharp')
const dir=process.argv[2]
const report=JSON.parse(await readFile(join(dir,'runs.json')))
assert.ok(report.door&&report.persistent)
for(const file of ['scene.mjs','index.html','grid.gd','door.mjs']){
 const hash=createHash('sha256').update(await readFile(join(import.meta.dirname,file))).digest('hex')
 assert.equal(hash,report.hashes[file],file)
}
const model=await readFile(join(dir,'model/door.glb'))
assert.equal(createHash('sha256').update(model).digest('hex'),report.hashes.door)
const changes=cameras.flatMap(({eye},i)=>
 (Math.abs(eye[2])<=4)!==(Math.abs(cameras[i-1]?.eye[2])<=4)?[i]:[])
assert.deepEqual(changes,[40,76,205,241])
const names=['engine','pc','godot'],images=[]
const n=report.samples.length/(2*names.length)
assert.ok(Number.isInteger(n)&&n>0)
for(const [row,name] of names.entries()){
 const runs=report.samples.filter(s=>s.name===name)
 assert.equal(runs.length,2*n)
 for(const [i,s] of runs.entries()){
   assert.equal(s.cache,i%2?'warm':'cold')
   assert.equal(s.doorTrace,changes.join(',')+',')
   assert.equal(s.times.length,cameras.length-1)
   if(!i)assert.ok(s.changedPixels.length===2&&s.changedPixels.every(v=>v>1000))
   if(name!=='godot')assert.ok(s.resources.some(r=>r.path==='/model/door.glb'&&r.decoded===model.length))
 }
 // Compare both halves of the opening. The left clears before the right.
 const halves=[]
 for(const [col,t] of [0,.5,1].entries()){
   const frame=sharp(join(dir,name+'-'+t+'.png'))
   const {width,height}=await frame.metadata()
   assert.deepEqual([width,height],[960,540])
   images.push({input:await frame.clone().resize(384,216).png().toBuffer(),left:384*col,top:216*row})
   halves.push(await Promise.all([410,530].map(left=>frame.clone().extract({left,top:340,width:20,height:20}).removeAlpha().raw().toBuffer())))
 }
 const [r,g,b]=halves[0][0]
 assert.ok(g>r+20&&b>r+20,name+' lost teal vertex colors')
 const delta=(a,b,side)=>halves[a][side].reduce((sum,x,i)=>sum+Math.abs(x-halves[b][side][i]),0)/halves[a][side].length
 assert.ok(delta(0,1,0)>20&&delta(0,1,1)<10&&delta(1,2,1)>20,name+' passage')
 console.log(name,n,'cold/warm pairs',runs[0].changedPixels)
}
await sharp({create:{width:1152,height:648,channels:3,background:'white'}}).composite(images).png().toFile(join(dir,'doors.png'))
