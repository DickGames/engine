import test from 'node:test'
import assert from 'node:assert/strict'
import {screenLabels} from './screen-labels.mjs'

test('priority, clipping and spacing precede visibility checks', () => {
  let checks=0
  const a={x:30,y:40,w:40,h:20,visible:()=>{checks++;return true}}
  const b={...a,x:71}
  const c={...a,y:63}
  assert.deepEqual(screenLabels([{...a,x:-20},{...a,y:NaN},a,b,c],100,100,2),[a,c])
  assert.equal(checks,2)
  assert.deepEqual(screenLabels([b,a],100,100,2),[b])
})
test('occluded labels leave space and a dense stack needs one successful ray',()=>{
  let checks=0
  const a={x:2,y:10,w:30,h:20,visible:()=>++checks>1}
  const rows=Array.from({length:1000},()=>({...a}))
  assert.deepEqual(screenLabels(rows,100,100),[rows[1]])
  assert.equal(checks,2)
  assert.deepEqual(screenLabels([],100,100),[])
})
