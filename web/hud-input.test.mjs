import test from 'node:test'
import assert from 'node:assert/strict'
import {standardPad,nearestTarget} from './hud-input.mjs'
test('stick drift, button edges and unplug',()=>{
 const poll=standardPad(),p={mapping:'standard',index:0,axes:[.09,0,1,1],buttons:[{pressed:true}]}
 const a=poll([p])
 assert.deepEqual(a.move,[0,0]);assert.ok(Math.hypot(...a.look)<=1)
 assert.deepEqual(a.pressed,[0]);assert.deepEqual(poll([p]).pressed,[])
 assert.deepEqual(poll([]).look,[0,0]);assert.deepEqual(poll([p]).pressed,[0])
})
test('stable nearby choice immediately drops invalid targets',()=>{
 const a={id:1,distance:1},b={id:2,distance:.9}
 assert.equal(nearestTarget([a,b],1),a)
 assert.equal(nearestTarget([b],1),b)
 assert.equal(nearestTarget([],2),null)
})
