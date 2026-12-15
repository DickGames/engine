import test from 'node:test'
import assert from 'node:assert/strict'
import {bindSceneInput,bindSceneKeys,bindStick,steeringOrbitDelta} from './scene-input.mjs'

function surface() {
  const view = new EventTarget(), doc = new EventTarget(), canvas = new EventTarget()
  const captured = new Set()
  doc.defaultView = view
  Object.assign(canvas, {
    ownerDocument:doc, style:{}, getBoundingClientRect:()=>({left:100,top:50,width:400,height:200}),
    setPointerCapture:id=>captured.add(id), hasPointerCapture:id=>captured.has(id),
    releasePointerCapture:id=>captured.delete(id)
  })
  const send = (target,type,data) => target.dispatchEvent(Object.assign(new Event(type),data))
  const touch = (type,pointerId,clientX,clientY) =>
    send(canvas,type,{pointerId,clientX,clientY,pointerType:'touch',button:0})
  return {view,doc,canvas,captured,send,touch}
}

test('walk and look retain roles across the midpoint and clear on blur', () => {
  const {canvas,view,captured,send,touch} = surface()
  const movement = [], looks = []
  const input = bindSceneInput(canvas,{
    split:true, move:(x,y)=>movement.push([x,y]), look:(...v)=>looks.push(v), zoom:assert.fail
  })
  touch('pointerdown',1,240,170)
  touch('pointermove',1,340,170)
  touch('pointerdown',2,440,170)
  touch('pointermove',2,280,180)
  assert.deepEqual(movement.at(-1),[1,0])
  assert.deepEqual(looks,[[-160,10,true]])
  send(view,'blur')
  assert.equal(captured.size,0)
  assert.deepEqual(movement.at(-1),[0,0])
  input.dispose()
  touch('pointerdown',1,240,170)
  assert.equal(captured.size,0)
})

test('pinch from rest suppresses look until every contact lifts', () => {
  const {canvas,touch} = surface()
  const zoom = []
  bindSceneInput(canvas,{split:true,look:assert.fail,zoom:value=>zoom.push(value)})
  touch('pointerdown',1,200,100)
  touch('pointerdown',2,300,100)
  touch('pointermove',2,400,100)
  touch('pointercancel',1)
  touch('pointermove',2,440,100)
  assert.deepEqual(zoom,[Math.log(2)])
})

test('mirrored movement, capture loss and fixed-stick ownership', () => {
  const {canvas,touch} = surface()
  const moves = []
  const scene = bindSceneInput(canvas,{
    split:true,mirror:()=>true,look:assert.fail,zoom:assert.fail,move:(x,y)=>moves.push([x,y])
  })
  touch('pointerdown',1,400,120)
  touch('pointermove',1,400,190)
  touch('lostpointercapture',1)
  assert.deepEqual(moves,[[0,1],[0,0]])
  scene.dispose()
  const stick = bindStick(canvas,(x,y)=>moves.push([x,y]))
  touch('pointerdown',1,480,150)
  touch('pointerup',2)
  assert.equal(stick.active,true)
  assert.deepEqual(moves.at(-1),[1,0])
  touch('pointercancel',1)
  assert.equal(stick.active,false)
  assert.deepEqual(moves.at(-1),[0,0])
})

test('late pointer lock after key release is returned, keyboard remains independent', () => {
  const {canvas,view,doc,send} = surface()
  let exits = 0
  doc.exitPointerLock = () => { exits++; doc.pointerLockElement = null }
  const scene = bindSceneInput(canvas,{look:assert.fail,zoom:assert.fail})
  const keys = bindSceneKeys(canvas,{
    bindings:{walk:['KeyW','ArrowUp']}, lookKeys:['KeyW'],relativeLook:scene.relativeLook
  })
  send(view,'keydown',{code:'KeyW'})
  send(view,'keydown',{code:'ArrowUp'})
  send(view,'keyup',{code:'KeyW'})
  doc.pointerLockElement = canvas
  send(doc,'pointerlockchange')
  assert.equal(exits,1)
  assert.equal(keys.down('walk'),1)
  send(view,'blur')
  assert.equal(keys.down('walk'),0)
})

test('tap uses canvas coordinates and excludes drags, cancellation and multitouch',()=>{
  const {canvas,touch,send}=surface(), hits=[]
  bindSceneInput(canvas,{split:true,look(){},zoom(){},tap:(...p)=>hits.push(p)})
  touch('pointerdown',1,200,150);touch('pointerup',1,200,150)
  touch('pointerdown',1,200,150);touch('pointermove',1,230,150);touch('pointerup',1,200,150)
  touch('pointerdown',1,200,150);touch('pointercancel',1,200,150)
  touch('pointerdown',1,200,150);touch('pointerdown',2,300,150)
  touch('pointerup',2,300,150);touch('pointerup',1,200,150)
  for(const type of ['pointerdown','pointerup'])send(canvas,type,{pointerType:'mouse',button:0,pointerId:3,clientX:400,clientY:100})
  assert.deepEqual(hits,[[.25,.5],[.75,.25]])
})

test('steering orbit tracks actual turns through wrap, stalls and reversals', () => {
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a))
  for (const sign of [-1,1]) {
    let body = sign * 3, view = body
    for (let i = 0; i < 300; i++) {
      if (i >= 100) body = wrap(body + sign * .02)
      const step = steeringOrbitDelta(view, body, sign * .08, .5)
      assert.ok(step * sign >= 0 && Math.abs(step) <= .08)
      view = wrap(view + step)
      assert.ok(Math.abs(wrap(view - body)) <= .500001)
    }
    assert.ok(wrap(view - body) * sign > .4)
    assert.equal(steeringOrbitDelta(view, body, 0, .5), 0)
    assert.equal(steeringOrbitDelta(view, body, -sign * .1, .5), -sign * .1)
  }
})

test('steering orbit preserves free look outside the arc and never banks input', () => {
  assert.equal(steeringOrbitDelta(2, 0, .2, .5), 0)
  assert.equal(steeringOrbitDelta(2, 0, -.2, .5), -.2)
  assert.equal(steeringOrbitDelta(0, 0, 9, .5), .5)
  assert.equal(steeringOrbitDelta(NaN, 0, 1, .5), 0)
})
