import test from 'node:test'
import assert from 'node:assert/strict'
import {createScene} from './scene.mjs'
import {expandScene} from './scene-doc.mjs'
import createInstance, {createInstance as named} from './instance.mjs'

const DOC = {
  version: 1,
  nodes: [
    {
      id: 'world',
      x: 10,
      opacity: 0.5,
      tags: ['level'],
      children: [
        {
          id: 'player',
          y: 20,
          opacity: 0.5,
          tags: ['actor', 'player'],
          components: {sprite: {src: 'hero.png'}},
          children: [{id: 'shadow', visible: false, tags: ['fx'], opacity: 0.8}],
        },
        {id: 'prop', tags: ['actor'], visible: true},
      ],
    },
    {id: 'hud', opacity: 1, tags: ['ui'], components: {label: {text: 'hi'}}},
  ],
}

test('named and default exports match', () => {
  assert.equal(createInstance, named)
})

test('builds hierarchy from expandScene into createScene with find and transforms', () => {
  const scene = createScene()
  const records = expandScene(DOC)
  const inst = createInstance(scene, records, {
    sprite() {},
    label() {},
  })

  const world = inst.find('world')
  const player = inst.find('world/player')
  const shadow = inst.find('world/player/shadow')
  const hud = inst.find('hud')
  assert.ok(world)
  assert.ok(player)
  assert.ok(shadow)
  assert.ok(hud)
  assert.equal(inst.find('missing'), null)
  assert.equal(world.parent, scene.root)
  assert.equal(player.parent, world)
  assert.equal(shadow.parent, player)
  assert.equal(hud.parent, scene.root)
  assert.equal(world.x, 10)
  assert.equal(player.y, 20)
  assert.equal(world.data.path, 'world')
  assert.deepEqual(player.data.tags, ['actor', 'player'])
  assert.equal(player.data.components.sprite.src, 'hero.png')
  const w = player.world()
  assert.equal(w.x, 10)
  assert.equal(w.y, 20)
  inst.dispose()
  scene.destroy()
})

test('tagged returns matching nodes and visit skips invisible with inherited opacity', () => {
  const scene = createScene()
  const inst = createInstance(scene, expandScene(DOC), {
    sprite() {},
    label() {},
  })

  assert.deepEqual(
    inst.tagged('actor').map((n) => n.data.path),
    ['world/player', 'world/prop'],
  )
  assert.deepEqual(
    inst.tagged('ui').map((n) => n.data.path),
    ['hud'],
  )
  assert.deepEqual(inst.tagged('none'), [])

  const seen = []
  inst.visit((node, opacity, path) => {
    seen.push([path, opacity])
  })
  assert.deepEqual(seen, [
    ['world', 0.5],
    ['world/player', 0.25],
    ['world/prop', 0.5],
    ['hud', 1],
  ])
  inst.dispose()
  scene.destroy()
})

test('component factories receive options and subscribe disposers; dispose destroys only roots', () => {
  const scene = createScene()
  const keep = scene.group({x: 99})
  const released = []
  const calls = []
  const inst = createInstance(scene, expandScene(DOC), {
    sprite(node, options) {
      calls.push(['sprite', node.data.path, options])
      return () => released.push('sprite:' + node.data.path)
    },
    label(node, options) {
      calls.push(['label', node.data.path, options])
      return () => released.push('label:' + node.data.path)
    },
  })

  assert.deepEqual(calls, [
    ['sprite', 'world/player', {src: 'hero.png'}],
    ['label', 'hud', {text: 'hi'}],
  ])
  assert.equal(inst.find('world').alive, true)
  assert.equal(keep.alive, true)
  assert.ok(scene.root.children.includes(keep))

  inst.dispose()
  assert.equal(inst.find('world'), null)
  assert.equal(inst.find('hud'), null)
  assert.deepEqual(released.sort(), ['label:hud', 'sprite:world/player'])
  assert.equal(keep.alive, true)
  assert.equal(keep.x, 99)
  assert.ok(scene.root.children.includes(keep))
  assert.equal(scene.root.children.some((n) => n.data?.path === 'world'), false)

  inst.dispose()
  keep.destroy()
  scene.destroy()
})

test('factory errors roll back partial nodes and leave the scene clean', () => {
  const scene = createScene()
  const keep = scene.group({data: {keep: true}})
  const before = scene.root.children.length
  const released = []

  assert.throws(
    () =>
      createInstance(scene, expandScene(DOC), {
        sprite(node) {
          return () => released.push(node.data.path)
        },
        label() {
          throw new Error('label failed')
        },
      }),
    /label failed/,
  )

  assert.equal(scene.root.children.length, before)
  assert.equal(keep.alive, true)
  assert.deepEqual(released, ['world/player'])
  keep.destroy()
  scene.destroy()
})

test('unknown component rolls back and empty records are fine', () => {
  const scene = createScene()
  assert.throws(
    () => createInstance(scene, expandScene({version: 1, nodes: [{id: 'a', components: {nope: {}}}]}), {}),
    /Unknown component "nope"/,
  )
  assert.equal(scene.root.children.length, 0)

  const empty = createInstance(scene, expandScene({version: 1, nodes: []}))
  assert.equal(empty.find('a'), null)
  empty.visit(() => assert.fail('no visit'))
  empty.dispose()

  const a = createInstance(scene, expandScene({version: 1, nodes: [{id: 'one'}]}))
  const b = createInstance(scene, expandScene({version: 1, nodes: [{id: 'two'}]}))
  assert.ok(a.find('one'))
  assert.ok(b.find('two'))
  a.dispose()
  assert.equal(a.find('one'), null)
  assert.ok(b.find('two')?.alive)
  b.dispose()
  scene.destroy()
})
