import test from 'node:test'
import assert from 'node:assert/strict'
import {pointRoute} from './point-route.mjs'
import {hitTarget,throwArc} from './scene-target.mjs'
import {pickSurface} from './scene-pick.mjs'
test('pick closest support, reject sky and vertical edges',()=>{
 assert.deepEqual(pickSurface([0,2,0,0,-1,0],()=>1),[0,1,0])
 assert.equal(pickSurface([0,1,0,0,1,0],()=>0),null)
 assert.equal(pickSurface([0,1,0,1,0,0],x=>x>1?2:0),null)
})
test('route bends round a partition and respects bounds',()=>{
 const path=pointRoute([0,0],[4,0],(x,z)=>Math.abs(x-2)>.34||Math.abs(z)>1)
 assert.ok(path.length>1 && path.some(([,z])=>Math.abs(z)>1))
 assert.equal(pointRoute([0,0],[4,0],(x,z)=>x<1,{limit:150}),null)
 assert.deepEqual(pointRoute([0,0],[1,0],()=>true,{radius:1.3}),[])
})
test('touch hit slop and ballistic landing',()=>{
 const t={x:0,y:0,r:4,depth:1}
 assert.equal(hitTarget([t],19,0,true),t)
 assert.equal(hitTarget([t],19,0,false),null)
 const path=throwArc([0,1,0],[2,0,0],10,()=>0)
 assert.ok(Math.abs(path.at(-1)[0]-.894)<.02 && Math.abs(path.at(-1)[1])<.01)
})
import {sceneKey,followRoute} from './scene-pick.mjs'
test('honour focused controls, manual movement and blocked paths',()=>{
 assert.equal(sceneKey({target:{closest:()=>true}}),false)
 const f=followRoute([[0,0],[1,0]])
 assert.deepEqual(f(0,0,.01),[1,0])
 assert.equal(f(0,0,1),null)
 assert.deepEqual(f(1,0,.01),[])
})
import {boxOutline} from './scene-pick.mjs'
test('orthographic projected outline ignores hidden corners',()=>{
 assert.equal(boxOutline([0,0,0],[1,2,3],0,(x,y,z)=>[x,z]).length,4)
})
