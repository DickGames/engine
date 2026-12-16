import test from 'node:test'
import assert from 'node:assert/strict'
import {bindSceneInput,bindSceneKeys,bindStick,createVehicleFollow,steeringOrbitDelta,vehicleSteering} from './scene-input.mjs'

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a))
const baseFollow = {bearing: 0, turn: 0, follow: true, maxLead: .5, dt: 1 / 60}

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

test('vehicle steering matches thrust signs and keeps target without reverse flip', () => {
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a))
  const base = {view: .2, bearing: 0, orbit: .08, turn: 0, follow: true, maxLead: .5}
  const forward = vehicleSteering({...base, thrust: 1})
  const reverse = vehicleSteering({...base, thrust: -1})
  assert.deepEqual(forward, reverse)
  assert.equal(forward.delta, steeringOrbitDelta(base.view, base.bearing, base.orbit, base.maxLead))
  assert.equal(forward.target, wrap(base.view + forward.delta))
  const idle = vehicleSteering({...base, orbit: 0, thrust: -1})
  assert.equal(idle.delta, 0)
  assert.equal(idle.target, wrap(base.view))
})

test('vehicle steering follows wrap, stalled hold, release and free-orbit cases', () => {
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a))
  for (const thrust of [-1, 1]) {
    let bearing = 3, view = bearing
    for (let i = 0; i < 200; i++) {
      bearing = wrap(bearing + .03)
      const {delta, target} = vehicleSteering({
        view, bearing, orbit: .1, thrust, turn: 0, follow: true, maxLead: .5
      })
      assert.equal(delta, steeringOrbitDelta(view, bearing, .1, .5))
      assert.equal(target, wrap(view + delta))
      view = target
      assert.ok(Math.abs(wrap(view - bearing)) <= .500001)
    }
  }
  let view = 0
  const bearing = 0
  for (let i = 0; i < 80; i++) {
    const {delta, target} = vehicleSteering({
      view, bearing, orbit: .2, thrust: i < 40 ? 1 : -1, turn: 0, follow: true, maxLead: .5
    })
    view = target
    assert.ok(Math.abs(wrap(view - bearing)) <= .500001)
    if (i > 40) assert.ok(Math.abs(delta) < 1e-12)
  }
  assert.ok(Math.abs(wrap(view - bearing)) > .4)
  assert.deepEqual(
    vehicleSteering({view, bearing, orbit: 0, thrust: 1, turn: 0, follow: true, maxLead: .5}),
    {delta: 0, target: wrap(view)}
  )
  const base = {view: 1, bearing: 0, orbit: .15, thrust: -1, turn: 0, follow: true, maxLead: .5}
  for (const override of [{bearing: null}, {turn: 1}, {thrust: 0}, {follow: false}, {view: NaN}]) {
    assert.deepEqual(vehicleSteering({...base, ...override}), {delta: .15, target: null})
  }
  assert.deepEqual(vehicleSteering({...base, orbit: NaN, thrust: 0}), {delta: 0, target: null})
})

test('vehicle follow delegates assisted orbit then coasts forward bearing', () => {
  const follow = createVehicleFollow({damping: 12})
  let view = 0, bearing = 0
  const assisted = follow.step({...baseFollow, view, bearing, orbit: .1, thrust: 1})
  assert.deepEqual(assisted, vehicleSteering({view, bearing, orbit: .1, thrust: 1, turn: 0, follow: true, maxLead: .5}))
  view = wrap(view + assisted.delta)
  const offset = wrap(view - bearing)
  const released = follow.step({...baseFollow, view, bearing, orbit: 0, thrust: 1})
  assert.equal(released.delta, 0)
  assert.equal(released.target, assisted.target)
  bearing = .18
  for (let i = 0; i < 360; i++) {
    const out = follow.step({...baseFollow, view, bearing, orbit: 0, thrust: 1})
    view = wrap(view + out.delta)
    assert.equal(out.target, assisted.target)
  }
  assert.ok(Math.abs(wrap(view - bearing) - offset) < .02)
  const hold = follow.step({...baseFollow, view, bearing, orbit: 0, thrust: 1})
  assert.deepEqual(hold, {delta: 0, target: assisted.target})
})

test('vehicle follow reverse thrust preserves offset across wrap', () => {
  const follow = createVehicleFollow({damping: 14})
  let view = -.25, bearing = Math.PI - .08
  const assist = follow.step({...baseFollow, view, bearing, orbit: -.07, thrust: -1})
  assert.deepEqual(assist, vehicleSteering({view, bearing, orbit: -.07, thrust: -1, turn: 0, follow: true, maxLead: .5}))
  view = wrap(view + assist.delta)
  const offset = wrap(view - bearing)
  follow.step({...baseFollow, view, bearing, orbit: 0, thrust: -1})
  bearing = wrap(bearing + .4)
  for (let i = 0; i < 420; i++) {
    const out = follow.step({...baseFollow, view, bearing, orbit: 0, thrust: -1})
    view = wrap(view + out.delta)
    assert.equal(out.target, assist.target)
  }
  assert.ok(Math.abs(wrap(view - bearing) - offset) < .03)
})

test('vehicle follow simultaneous release coasts neutral with null target', () => {
  const follow = createVehicleFollow({damping: 16})
  let view = .12, bearing = .12
  follow.step({...baseFollow, view, bearing, orbit: .1, thrust: 1})
  const offset = wrap(view - bearing)
  follow.step({...baseFollow, follow: false, view, bearing, orbit: 0, thrust: 0})
  bearing = .28
  let total = 0
  for (let i = 0; i < 280; i++) {
    const out = follow.step({...baseFollow, follow: false, view, bearing, orbit: 0, thrust: 0})
    total += out.delta
    view = wrap(view + out.delta)
    assert.equal(out.target, null)
  }
  assert.ok(Math.abs(total) > .05)
  assert.ok(Math.abs(wrap(view - bearing) - offset) < .03)
})

test('vehicle follow reset stalls without drift and cancels on free orbit', () => {
  const follow = createVehicleFollow({damping: 10})
  follow.step({...baseFollow, view: 0, bearing: 0, orbit: .1, thrust: 1})
  follow.step({...baseFollow, view: 0, bearing: 0, orbit: 0, thrust: 1})
  follow.reset()
  assert.deepEqual(
    follow.step({...baseFollow, view: .4, bearing: 0, orbit: .2, thrust: 0}),
    vehicleSteering({view: .4, bearing: 0, orbit: .2, thrust: 0, turn: 0, follow: true, maxLead: .5})
  )
  let v = .9, b = .9
  follow.step({...baseFollow, view: v, bearing: b, orbit: .08, thrust: 1})
  v = wrap(v + .03)
  follow.step({...baseFollow, view: v, bearing: b, orbit: 0, thrust: 1})
  for (let i = 0; i < 240; i++) {
    const out = follow.step({...baseFollow, view: v, bearing: b, orbit: 0, thrust: 1})
    v = wrap(v + out.delta)
    if (i > 30) assert.ok(Math.abs(out.delta) < 2e-4)
  }
  assert.deepEqual(
    follow.step({...baseFollow, view: v, bearing: b, orbit: .25, thrust: 1}),
    vehicleSteering({...baseFollow, view: v, bearing: b, orbit: .25, thrust: 1})
  )
})

test('coasting tolerates delayed poses and yields immediately to free look', () => {
  const follow = createVehicleFollow()
  const input = {...baseFollow, view: 0, thrust: 1, orbit: .1}
  follow.step(input)
  Object.assign(input, {view: .1, orbit: 0, thrust: 0, follow: false})
  for (let i=0; i<21; i++) assert.equal(follow.step(input).delta, 0)
  input.bearing = .21
  assert.ok(follow.step(input).delta > 0)
  assert.deepEqual(follow.step({...input, orbit: -.1}), {delta: -.1, target: null})
  assert.deepEqual(follow.step(input), {delta: 0, target: null})
})
