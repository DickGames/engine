import test from 'node:test'
import assert from 'node:assert/strict'
import {createScene} from './scene.mjs'

test('nested groups compose local transforms into world space', () => {
  const scene = createScene()
  const parent = scene.group({x: 10, y: 20, rotation: Math.PI / 2, scaleX: 2, scaleY: 2})
  const child = parent.group({x: 5, y: 0})
  const w = child.world()
  assert.ok(Math.abs(w.x - 10) < 1e-9)
  assert.ok(Math.abs(w.y - 30) < 1e-9)
  assert.ok(Math.abs(w.rotation - Math.PI / 2) < 1e-9)
  assert.equal(w.scaleX, 2)
  assert.equal(w.scaleY, 2)
  const back = child.local(w.x, w.y)
  assert.ok(Math.abs(back.x) < 1e-9)
  assert.ok(Math.abs(back.y) < 1e-9)
  scene.destroy()
})

test('local events bubble until stopped', () => {
  const scene = createScene()
  const parent = scene.group()
  const child = parent.group()
  const log = []
  parent.on('ping', () => log.push('parent'))
  child.on('ping', () => log.push('child'))
  child.emit('ping', {})
  assert.deepEqual(log, ['child'])
  const leaf = child.group({x: 0, y: 0, width: 10, height: 10})
  leaf.on('tap', (e) => {
    log.push('leaf')
    e.stop = e.block === true
  })
  parent.on('tap', () => log.push('parent-tap'))
  log.length = 0
  scene.dispatch('tap', {x: 1, y: 1, block: false})
  assert.deepEqual(log, ['leaf', 'parent-tap'])
  log.length = 0
  scene.dispatch('tap', {x: 1, y: 1, block: true})
  assert.deepEqual(log, ['leaf'])
  scene.destroy()
})

test('HUD and modal stack block field input while pause freezes world', () => {
  const scene = createScene()
  const field = scene.group({layer: 'world', x: 0, y: 0, width: 100, height: 100})
  const hud = scene.group({layer: 'hud', x: 0, y: 0, width: 40, height: 40})
  const modal = scene.group({layer: 'modal', x: 0, y: 0, width: 20, height: 20})
  const hits = []
  field.on('tap', () => hits.push('field'))
  hud.on('tap', () => hits.push('hud'))
  modal.on('tap', () => hits.push('modal'))

  assert.equal(scene.dispatch('tap', {x: 10, y: 10})?.layer, 'modal')
  assert.deepEqual(hits, ['modal'])
  hits.length = 0
  assert.equal(scene.dispatch('tap', {x: 30, y: 30})?.layer, 'hud')
  assert.deepEqual(hits, ['hud'])
  hits.length = 0
  assert.equal(scene.dispatch('tap', {x: 50, y: 50})?.layer, 'world')
  assert.deepEqual(hits, ['field'])

  scene.pause('menu')
  assert.equal(scene.paused, true)
  assert.equal(scene.allows('world'), false)
  assert.equal(scene.allows('hud'), true)
  hits.length = 0
  assert.equal(scene.dispatch('tap', {x: 50, y: 50}), null)
  assert.equal(scene.dispatch('tap', {x: 30, y: 30})?.layer, 'hud')
  assert.deepEqual(hits, ['hud'])

  scene.push('modal')
  assert.equal(scene.focus, 'modal')
  assert.equal(scene.allows('hud'), false)
  assert.equal(scene.allows('modal'), true)
  hits.length = 0
  assert.equal(scene.dispatch('tap', {x: 30, y: 30}), null)
  assert.equal(scene.dispatch('tap', {x: 10, y: 10})?.layer, 'modal')
  assert.deepEqual(hits, ['modal'])
  assert.equal(scene.pop(), 'modal')
  scene.resume('menu')
  assert.equal(scene.paused, false)
  assert.equal(scene.allows('world'), true)
  scene.destroy()
})

test('destroy cancels timers, subscriptions and pending async', async () => {
  let now = 0
  const scene = createScene({clock: () => now})
  const ticks = []
  const released = []
  scene.delay(10, () => ticks.push('delay'))
  scene.every(5, () => ticks.push('every'))
  scene.subscribe(() => released.push('sub'))
  let aborted = false
  const pending = scene.run(async (signal) => {
    await new Promise((resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          aborted = true
          reject(new Error('aborted'))
        },
        {once: true},
      )
    })
    ticks.push('late')
  })

  now = 5
  assert.equal(scene.tick(5), 1)
  assert.deepEqual(ticks, ['every'])
  scene.destroy()
  assert.equal(scene.disposed, true)
  assert.deepEqual(released, ['sub'])
  assert.equal(scene.signal.aborted, true)
  await pending
  assert.equal(aborted, true)
  assert.ok(!ticks.includes('late'))
  now = 100
  assert.equal(scene.tick(100), 0)
  assert.throws(() => scene.group(), /disposed/)
  scene.destroy()
})

test('node destroy removes subtree without leaking timers', () => {
  const scene = createScene()
  const group = scene.group()
  const child = group.group()
  let fired = 0
  child.delay(0, () => fired++)
  group.destroy()
  assert.equal(child.alive, false)
  assert.equal(group.alive, false)
  assert.equal(scene.tick(0), 0)
  assert.equal(fired, 0)
  assert.equal(scene.root.alive, true)
  scene.destroy()
})

test('nested rotated nonuniform scale composes affine world and inverse local transforms', () => {
  const scene = createScene()
  const parent = scene.group({x: 10, y: 20, scaleX: 2, scaleY: 0.5})
  const child = parent.group({x: 3, y: 4, rotation: Math.PI / 2, scaleX: 1, scaleY: 3})
  const leaf = child.group({x: 2, y: 5, width: 4, height: 6})

  const w = leaf.world()
  assert.ok(Math.abs(w.x - -14) < 1e-9)
  assert.ok(Math.abs(w.y - 23) < 1e-9)
  assert.ok(Math.abs(w.rotation - Math.PI / 2) < 1e-9)
  assert.ok(Math.abs(w.scaleX - 0.5) < 1e-9)
  assert.ok(Math.abs(w.scaleY - 6) < 1e-9)

  const inside = leaf.local(-26, 23.5)
  assert.ok(Math.abs(inside.x - 1) < 1e-9)
  assert.ok(Math.abs(inside.y - 2) < 1e-9)
  assert.equal(leaf.contains(-26, 23.5), true)
  assert.equal(scene.hit(-26, 23.5), leaf)
  assert.equal(leaf.contains(-26, 25.25), false)

  const collapsed = scene.group({x: 5, y: 5, scaleX: 0, scaleY: 1, width: 10, height: 10})
  const singular = collapsed.local(5, 5)
  assert.ok(Number.isNaN(singular.x))
  assert.ok(Number.isNaN(singular.y))
  assert.equal(collapsed.contains(5, 5), false)
  scene.destroy()
})

test('add prevents cycles, root reparenting, and cross-scene adoption', () => {
  const sceneA = createScene()
  const sceneB = createScene()
  const parent = sceneA.group()
  const child = parent.group()
  const grandchild = child.group()
  const other = sceneB.group()

  assert.throws(() => parent.add(parent), /cycle/)
  assert.throws(() => grandchild.add(parent), /cycle/)
  assert.throws(() => parent.add(other), /another scene/)
  assert.equal(other.parent, sceneB.root)

  const detached = sceneA.group()
  assert.equal(sceneA.root.remove(detached), true)
  assert.throws(() => detached.add(sceneA.root), /root/)

  const sibling = sceneA.group()
  sibling.add(grandchild)
  assert.equal(grandchild.parent, sibling)
  assert.equal(child.children.includes(grandchild), false)

  let released = false
  detached.subscribe(() => {
    released = true
  })
  sceneA.destroy()
  assert.equal(detached.alive, false)
  assert.equal(released, true)
  sceneB.destroy()
})

test('fired one-shot timers do not re-fire and clean up safely', () => {
  let now = 0
  const scene = createScene({clock: () => now})
  const node = scene.group()
  let count = 0
  const cancel = node.delay(10, () => count++)

  now = 10
  assert.equal(scene.tick(10), 1)
  assert.equal(count, 1)
  cancel()
  now = 20
  assert.equal(scene.tick(20), 0)
  assert.equal(count, 1)
  node.destroy()
  scene.destroy()
})

test('run discards stale resolved values after abort', async () => {
  const scene = createScene()
  const node = scene.group()
  assert.equal(await node.run(async () => 'fresh'), 'fresh')

  let resolveNode
  const staleNode = node.run(
    () =>
      new Promise((resolve) => {
        resolveNode = resolve
      }),
  )
  node.destroy()
  resolveNode('stale-node')
  assert.equal(await staleNode, undefined)

  let resolveScene
  const staleScene = scene.run(
    () =>
      new Promise((resolve) => {
        resolveScene = resolve
      }),
  )
  scene.destroy()
  resolveScene('stale-scene')
  assert.equal(await staleScene, undefined)
})
