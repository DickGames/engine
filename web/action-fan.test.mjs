import test from 'node:test'
import assert from 'node:assert/strict'
import {fanOffsets} from './action-fan.mjs'
test('quarter arc clears adjacent 48px targets, including both ends',()=>{
 const p=fanOffsets(5,152)
 assert.deepEqual(p[0],[-152,0])
 assert.equal(p[4][1],-152)
 for(let i=1;i<p.length;i++)assert.ok(Math.hypot(p[i][0]-p[i-1][0],p[i][1]-p[i-1][1])>=56)
})
test('empty, single, mirrored and invalid layouts',()=>{
 assert.deepEqual(fanOffsets(0,1),[])
 assert.deepEqual(fanOffsets(1,100),[[-71,-71]])
 assert.deepEqual(fanOffsets(2,50,0,-90),[[50,0],[0,-50]])
 assert.throws(()=>fanOffsets(2,-1),RangeError)
})
