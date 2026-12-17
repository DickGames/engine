import test from 'node:test'
import assert from 'node:assert/strict'
import {createScene} from './scene.mjs'
import {expandScene} from './scene-doc.mjs'
import {createInstance} from './instance.mjs'
import {captureScene, restoreScene} from './scene-state.mjs'

const DOC = {
  version: 1,
  nodes: [
    {
      id: 'world',
      x: 10,
      y: 0,
      opacity: 0.5,
      tags: ['level'],
      children: [
        {
          id: 'player',
          x: 5,
          y: 20,
          tags: ['actor'],
          components: {sprite: {src: 'hero.png', frame: 0}},
        },
      ],
    },
  ],
}

function findPath(scene, path) {
  const stack = [...scene.root.children]
  while (stack.length) {
    const node = stack.pop()
    if (node.data?.path === path) return node
    for (let i = 0; i < node.children.length; i++) stack.push(node.children[i])
  }
  return null
}

function spriteCodec(runtime) {
  return {
    save(node) {
      return {src: runtime.get(node).src, frame: runtime.get(node).frame}
    },
    load(node, value) {
      runtime.set(node, {src: value.src, frame: value.frame})
      return () => runtime.delete(node)
    },
  }
}

const EMPTY_NODE = {
  x: 0,
  y: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  width: 0,
  height: 0,
  visible: true,
  opacity: 1,
  tags: [],
  metadata: null,
  components: {},
}

test('capture and restore createInstance tree with dynamic child, delete, stringify', () => {
  const scene = createScene()
  const runtime = new Map()
  const codecs = {sprite: spriteCodec(runtime)}
  const inst = createInstance(scene, expandScene(DOC), {
    sprite(node, options) {
      runtime.set(node, {src: options.src, frame: options.frame ?? 0})
      return () => runtime.delete(node)
    },
  })

  const world = inst.find('world')
  const player = inst.find('world/player')
  runtime.get(player).frame = 3
  player.set({x: 8, y: 24})

  const gem = world.group({
    x: 2,
    y: 4,
    width: 16,
    height: 16,
    data: {
      path: 'world/gem',
      parent: 'world',
      id: 'gem',
      visible: true,
      opacity: 0.8,
      tags: ['pickup'],
      components: {},
    },
  })

  const deco = world.group({
    x: 100,
    data: {path: 'world/deco', parent: 'world', id: 'deco', visible: true, opacity: 1, tags: [], components: {}},
  })
  deco.destroy()

  const snap = captureScene(scene, codecs)
  const text = JSON.stringify(snap)
  const parsed = JSON.parse(text)
  assert.equal(parsed.version, 1)
  assert.deepEqual(
    parsed.nodes.map((n) => n.id),
    ['world', 'world/player', 'world/gem'],
  )
  assert.equal(parsed.nodes.find((n) => n.id === 'world/deco'), undefined)
  assert.equal(parsed.nodes.find((n) => n.id === 'world/player').components.sprite.frame, 3)
  assert.equal(parsed.nodes.find((n) => n.id === 'world').layer, 'world')
  assert.deepEqual(parsed.nodes.find((n) => n.id === 'world').tags, ['level'])
  assert.equal(parsed.nodes.find((n) => n.id === 'world').metadata, null)

  const keep = scene.group({data: {path: 'keep'}})
  const before = scene.root.children.length

  const restored = restoreScene(parsed, createScene, codecs)
  assert.equal(scene.root.children.length, before)
  assert.equal(keep.alive, true)

  const rWorld = findPath(restored, 'world')
  const rPlayer = findPath(restored, 'world/player')
  const rGem = findPath(restored, 'world/gem')
  assert.ok(rWorld)
  assert.ok(rPlayer)
  assert.ok(rGem)
  assert.equal(findPath(restored, 'world/deco'), null)

  assert.deepEqual(rPlayer.world(), {x: 18, y: 24, rotation: 0, scaleX: 1, scaleY: 1})
  assert.deepEqual(rGem.world(), {x: 12, y: 4, rotation: 0, scaleX: 1, scaleY: 1})
  assert.equal(rWorld.data.opacity, 0.5)
  assert.deepEqual(rWorld.data.tags, ['level'])
  assert.equal(rGem.data.opacity, 0.8)
  assert.deepEqual(rGem.data.tags, ['pickup'])
  assert.deepEqual(runtime.get(rPlayer), {src: 'hero.png', frame: 3})
  assert.deepEqual(rPlayer.data.components.sprite, {src: 'hero.png', frame: 3})
  assert.equal(rWorld.layer, 'world')
  assert.equal(rPlayer.layer, 'world')
  assert.equal(rGem.layer, 'world')

  assert.throws(
    () =>
      restoreScene(
        {
          version: 1,
          nodes: [{...EMPTY_NODE, id: 'a', parent: 'a', layer: 'world'}],
        },
        createScene,
        codecs,
      ),
    /[Cc]ycle/,
  )
  assert.equal(keep.alive, true)
  assert.equal(scene.root.children.length, before)

  assert.throws(
    () =>
      restoreScene(
        {
          version: 1,
          nodes: [{...EMPTY_NODE, id: 'a', parent: 'missing', layer: 'world'}],
        },
        createScene,
        codecs,
      ),
    /Missing parent/,
  )

  inst.dispose()
  keep.destroy()
  scene.destroy()
  restored.destroy()
})

test('layer tags metadata roundtrip JSON with nested independent layers', () => {
  const scene = createScene()
  const left = scene.group({
    layer: 'world',
    x: 1,
    data: {
      path: 'left',
      id: 'left',
      visible: true,
      opacity: 1,
      tags: ['a'],
      metadata: {score: 2, tags: ['nested-meta']},
      components: {},
    },
  })
  const hud = left.group({
    layer: 'hud',
    x: 3,
    data: {
      path: 'left/hud',
      id: 'hud',
      visible: true,
      opacity: 1,
      tags: ['panel'],
      metadata: [1, 'two', {ok: true}],
      components: {},
    },
  })
  const modal = scene.group({
    layer: 'modal',
    x: 9,
    data: {
      path: 'modal',
      id: 'modal',
      visible: true,
      opacity: 1,
      tags: [],
      metadata: 'note',
      components: {},
    },
  })
  void hud

  const snap = captureScene(scene)
  assert.deepEqual(
    snap.nodes.map((n) => [n.id, n.layer, n.tags, n.metadata]),
    [
      ['left', 'world', ['a'], {score: 2, tags: ['nested-meta']}],
      ['left/hud', 'hud', ['panel'], [1, 'two', {ok: true}]],
      ['modal', 'modal', [], 'note'],
    ],
  )
  assert.deepEqual(
    scene.root.children.map((n) => n.data.path),
    ['left', 'modal'],
  )
  assert.deepEqual(
    left.children.map((n) => n.data.path),
    ['left/hud'],
  )

  const text = JSON.stringify(snap)
  const restored = restoreScene(JSON.parse(text), createScene)
  assert.deepEqual(
    restored.root.children.map((n) => [n.data.path, n.layer]),
    [
      ['left', 'world'],
      ['modal', 'modal'],
    ],
  )
  const rLeft = findPath(restored, 'left')
  const rHud = findPath(restored, 'left/hud')
  const rModal = findPath(restored, 'modal')
  assert.equal(rHud.layer, 'hud')
  assert.equal(rHud.parent, rLeft)
  assert.deepEqual(rLeft.data.tags, ['a'])
  assert.deepEqual(rLeft.data.metadata, {score: 2, tags: ['nested-meta']})
  assert.deepEqual(rHud.data.tags, ['panel'])
  assert.deepEqual(rHud.data.metadata, [1, 'two', {ok: true}])
  assert.deepEqual(rModal.data.tags, [])
  assert.equal(rModal.data.metadata, 'note')
  assert.deepEqual(captureScene(restored), snap)

  scene.destroy()
  restored.destroy()
})

test('malformed layer rejected', () => {
  assert.throws(
    () =>
      restoreScene(
        {version: 1, nodes: [{...EMPTY_NODE, id: 'a', parent: null, layer: 'ui'}]},
        createScene,
      ),
    /layer/,
  )
  assert.throws(
    () =>
      restoreScene(
        {version: 1, nodes: [{...EMPTY_NODE, id: 'a', parent: null}]},
        createScene,
      ),
    /layer/,
  )
})

test('load hook failure releases temp scene', () => {
  let destroyed = false
  const snap = {
    version: 1,
    nodes: [
      {
        ...EMPTY_NODE,
        id: 'a',
        parent: null,
        layer: 'world',
        components: {bad: {n: 1}},
      },
    ],
  }
  assert.throws(
    () =>
      restoreScene(
        snap,
        () => {
          const scene = createScene()
          const orig = scene.destroy.bind(scene)
          scene.destroy = () => {
            destroyed = true
            return orig()
          }
          return scene
        },
        {
          bad: {
            load() {
              throw new Error('load failed')
            },
          },
        },
      ),
    /load failed/,
  )
  assert.equal(destroyed, true)
})
