import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createViewport,
  createFocusScopes,
  createActions,
  bindPointers,
  createInput,
} from './input.mjs'

function surface(rect = { left: 100, top: 50, width: 400, height: 200 }) {
  const view = new EventTarget()
  const doc = new EventTarget()
  const canvas = new EventTarget()
  const captured = new Set()
  doc.defaultView = view
  doc.hidden = false
  Object.assign(canvas, {
    ownerDocument: doc,
    style: {},
    getBoundingClientRect: () => ({ ...rect }),
    setPointerCapture: id => captured.add(id),
    hasPointerCapture: id => captured.has(id),
    releasePointerCapture: id => captured.delete(id),
  })
  const send = (target, type, data) =>
    target.dispatchEvent(Object.assign(new Event(type), data))
  const pointer = (type, pointerId, clientX, clientY, extra = {}) =>
    send(canvas, type, {
      pointerId,
      clientX,
      clientY,
      pointerType: 'touch',
      button: 0,
      ...extra,
    })
  return { view, doc, canvas, captured, send, pointer }
}

test('viewport letterboxes with DPR, safe margins, resize and coordinate roundtrip', () => {
  const vp = createViewport({ width: 320, height: 180, dpr: 2 })
  assert.equal(vp.bufferWidth, 640)
  assert.equal(vp.bufferHeight, 360)
  vp.resize(800, 600, 3)
  assert.equal(vp.dpr, 3)
  assert.equal(vp.bufferWidth, 960)
  assert.equal(vp.scale, Math.min(800 / 320, 600 / 180))
  assert.ok(Math.abs(vp.contentWidth - 320 * vp.scale) < 1e-9)
  assert.ok(Math.abs(vp.offsetX - (800 - vp.contentWidth) / 2) < 1e-9)

  vp.setSafe({ top: 40, left: 20, right: 20, bottom: 10 })
  const usableW = 800 - 40
  const usableH = 600 - 50
  const scale = Math.min(usableW / 320, usableH / 180)
  assert.equal(vp.scale, scale)
  assert.ok(Math.abs(vp.offsetX - (20 + (usableW - 320 * scale) / 2)) < 1e-9)
  assert.ok(Math.abs(vp.offsetY - (40 + (usableH - 180 * scale) / 2)) < 1e-9)

  const originLeft = 10
  const originTop = 5
  for (const [vx, vy] of [
    [0, 0],
    [160, 90],
    [320, 180],
    [40.5, 17.25],
  ]) {
    const client = vp.virtualToClient(vx, vy, originLeft, originTop)
    const back = vp.clientToVirtual(client.x, client.y, originLeft, originTop)
    assert.ok(Math.abs(back.x - vx) < 1e-9)
    assert.ok(Math.abs(back.y - vy) < 1e-9)
    assert.equal(back.inside, true)
  }
  const outside = vp.clientToVirtual(originLeft, originTop, originLeft, originTop)
  assert.equal(outside.inside, false)
  assert.throws(() => createViewport({ width: 0, height: 1 }), RangeError)
  assert.throws(() => vp.resize(-1, 10), RangeError)
})

test('focus scopes gate acceptance as a LIFO stack', () => {
  const focus = createFocusScopes()
  assert.equal(focus.allows('field'), true)
  focus.push('field')
  assert.equal(focus.allows('field'), true)
  assert.equal(focus.allows('menu'), false)
  focus.push('menu')
  assert.equal(focus.top, 'menu')
  assert.equal(focus.allows('field'), false)
  assert.equal(focus.allows('menu'), true)
  assert.equal(focus.pop('field'), null)
  assert.equal(focus.pop('menu'), 'menu')
  assert.equal(focus.allows('field'), true)
  focus.clear()
  assert.equal(focus.size, 0)
  assert.throws(() => focus.push(null), TypeError)
})

test('actions merge keyboard edges and gamepad buttons with clear on release', () => {
  const actions = createActions({
    jump: { keyboard: ['Space'], gamepad: [0] },
    left: { keyboard: ['KeyA'], gamepad: ['Axis0-'] },
  })
  assert.equal(actions.key('Space', true), true)
  assert.deepEqual(actions.pressed(), ['jump'])
  assert.deepEqual({ ...actions.sample() }, { jump: 1, left: 0 })
  assert.deepEqual(actions.pressed(), [])
  actions.key('Space', false)
  assert.equal(actions.down('jump'), 0)

  const pad = {
    connected: true,
    axes: [-0.9, 0],
    buttons: [{ pressed: true }, { pressed: false }],
  }
  actions.poll([pad])
  assert.equal(actions.down('jump'), 1)
  assert.equal(actions.down('left'), 1)
  assert.deepEqual(actions.pressed().sort(), ['jump', 'left'])
  actions.poll([{ ...pad, buttons: [{ pressed: false }], axes: [0, 0] }])
  assert.deepEqual({ ...actions.sample() }, { jump: 0, left: 0 })
  actions.key('KeyA', true)
  actions.clear()
  assert.equal(actions.down('left'), 0)
})

test('pointers capture, multitouch, cancel and focus scope', () => {
  const { canvas, captured, pointer, view, send } = surface()
  const focus = createFocusScopes()
  focus.push('game')
  const log = []
  const bind = bindPointers(canvas, {
    focus,
    scope: 'game',
    onDown: p => log.push(['down', p.id, p.x, p.y, p.count]),
    onMove: p => log.push(['move', p.id, p.count]),
    onUp: p => log.push(['up', p.id, p.reason, p.count]),
    onCancel: p => log.push(['cancel', p.id, p.reason, p.count]),
  })

  pointer('pointerdown', 1, 120, 60)
  pointer('pointerdown', 2, 200, 80)
  assert.equal(captured.size, 2)
  assert.equal(bind.size, 2)
  pointer('pointermove', 1, 140, 70)
  pointer('pointercancel', 2, 200, 80)
  assert.equal(bind.size, 1)
  assert.ok(log.some(e => e[0] === 'cancel' && e[1] === 2))
  pointer('pointerup', 1, 140, 70)
  assert.equal(captured.size, 0)

  focus.push('menu')
  pointer('pointerdown', 3, 120, 60)
  assert.equal(bind.size, 0)

  focus.pop('menu')
  pointer('pointerdown', 4, 120, 60)
  assert.equal(bind.size, 1)
  send(view, 'blur')
  assert.equal(bind.size, 0)
  assert.equal(captured.size, 0)
  bind.dispose()
  pointer('pointerdown', 5, 120, 60)
  assert.equal(captured.size, 0)
})

test('bindPointers maps through viewport; createInput wires keys under scope', () => {
  const rect = { left: 0, top: 0, width: 640, height: 360 }
  const { canvas, pointer, view, send } = surface(rect)
  const viewport = createViewport({ width: 320, height: 180, dpr: 2 })
  viewport.resize(640, 360, 2)
  const hits = []
  bindPointers(canvas, {
    viewport,
    onDown: p => hits.push([p.x, p.y, p.inside]),
  })
  // Content is full-bleed at matching aspect: client (160,90) → virtual (80,45)
  pointer('pointerdown', 1, 160, 90)
  assert.equal(hits.length, 1)
  assert.ok(Math.abs(hits[0][0] - 80) < 1e-9)
  assert.ok(Math.abs(hits[0][1] - 45) < 1e-9)
  assert.equal(hits[0][2], true)

  const input = createInput(canvas, {
    bindings: { fire: { keyboard: ['KeyF'], gamepad: ['Button0'] } },
    viewport,
    scope: 'game',
  })
  assert.equal(input.focus.top, 'game')
  send(view, 'keydown', { code: 'KeyF' })
  assert.equal(input.actions.down('fire'), 1)
  input.focus.push('pause')
  send(view, 'keydown', { code: 'KeyF' })
  // still held from before; new keys ignored while paused — release then press
  send(view, 'keyup', { code: 'KeyF' })
  assert.equal(input.actions.down('fire'), 0)
  send(view, 'keydown', { code: 'KeyF' })
  assert.equal(input.actions.down('fire'), 0)
  input.focus.pop('pause')
  send(view, 'keydown', { code: 'KeyF' })
  assert.equal(input.actions.down('fire'), 1)
  input.dispose()
  assert.equal(input.focus.top, null)
})

test('disposing a covered input scope removes it without stranding focus', () => {
  const { canvas } = surface()
  const focus = createFocusScopes()
  const game = createInput(canvas, { focus, scope: 'game', bindings: {} })
  const menu = createInput(canvas, { focus, scope: 'menu', bindings: {} })
  assert.equal(focus.top, 'menu')
  assert.deepEqual([focus.allows('game'), focus.allows('menu')], [false, true])
  game.dispose()
  assert.equal(focus.top, 'menu')
  assert.equal(focus.allows('menu'), true)
  assert.equal(focus.size, 1)
  menu.dispose()
  assert.equal(focus.top, null)
  assert.equal(focus.size, 0)
  assert.equal(focus.remove('missing'), null)
})
