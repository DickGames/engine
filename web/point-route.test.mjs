import test from 'node:test'
import assert from 'node:assert/strict'
import {approachRoute, departureStep} from './point-route.mjs'

test('approach goes around a solid back, stops at the front and respects occupancy', () => {
  const free = (x,z) => Math.abs(z) > .5 || Math.abs(x) > 1.3
  const start = [-.4,-.9], front = [-.8,.75]
  const path = approachRoute(start, front, free)
  assert.ok(path.some(([x]) => x < -1.3))
  let last = start
  for (const next of path) {
    for (let j=0;j<=40;j++) assert.ok(free(...last.map((x,i)=>x+(next[i]-x)*j/40)))
    last = next
  }
  assert.ok(Math.hypot(last[0]-front[0],last[1]-front[1])<.18)
  assert.deepEqual(approachRoute(front,front,free),[])
  assert.equal(approachRoute(start,front,()=>false),null)
})

test('stand in the requested direction or use a clear flank, never cross furniture', () => {
  assert.deepEqual(departureStep([0,0],[0,1],()=>true),[0,.52])
  const [x,z] = departureStep([0,0],[0,-1],(x,z)=> z>-.12 && x<.05)
  assert.ok(x<-.45 && z>-.12)
  assert.equal(departureStep([0,0],[1,0],()=>false),null)
})
