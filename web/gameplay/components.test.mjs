import test from 'node:test'
import assert from 'node:assert/strict'
import {createComponents} from './components.mjs'

const defs = {
  hp: {defaults: {v: 10}},
  armor: {requires: ['hp'], defaults: {v: 0}},
  ghost: {conflicts: ['armor']},
  tag: {},
}

function store() {
  return createComponents(defs)
}

test('rejects bad definitions: missing, cycle, self, unsafe', () => {
  assert.throws(() => createComponents(null), TypeError)
  assert.throws(() => createComponents([]), TypeError)
  assert.throws(
    () => createComponents({a: {requires: ['nope']}}),
    /Missing component: nope/,
  )
  assert.throws(
    () => createComponents({a: {requires: ['b']}, b: {requires: ['a']}}),
    /Cycle in component dependencies/,
  )
  assert.throws(
    () => createComponents({a: {requires: ['a']}}),
    /requires itself/,
  )
  assert.throws(
    () => createComponents({a: {conflicts: ['a']}}),
    /conflicts with itself/,
  )
  assert.throws(
    () => createComponents({a: {requires: ['b'], conflicts: ['b']}, b: {}}),
    /requires conflicting/,
  )
  assert.throws(
    () => createComponents(JSON.parse('{"__proto__":{}}')),
    /unsafe/,
  )
})

test('spawn merges defaults, validates requires and conflicts, avoids caller mutation', () => {
  const ecs = store()
  const input = {hp: {v: 3}, armor: {}}
  const view = ecs.spawn('hero', input)
  input.hp.v = 99
  assert.deepEqual(view.components, {armor: {v: 0}, hp: {v: 3}})
  assert.deepEqual(ecs.get('hero').components.hp, {v: 3})
  assert.throws(() => ecs.spawn('hero', {hp: {}}), /Duplicate entity/)
  assert.throws(() => ecs.spawn('x', {armor: {}}), /Missing component: hp/)
  assert.throws(() => ecs.spawn('y', {hp: {}, armor: {}, ghost: {}}), /Conflict/)
  assert.throws(() => ecs.spawn('z', {nope: {}}), /Unknown component/)
  assert.throws(() => ecs.spawn('', {hp: {}}), TypeError)
})

test('patch add/remove is atomic and rechecks deps', () => {
  const ecs = store()
  ecs.spawn('e', {hp: {}, armor: {v: 2}})
  const before = ecs.snapshot()
  assert.throws(() => ecs.patch('e', {remove: ['hp']}), /Missing component: hp/)
  assert.deepEqual(ecs.snapshot(), before)
  ecs.patch('e', {remove: ['armor'], add: {ghost: {}, tag: {}}})
  assert.deepEqual(Object.keys(ecs.get('e').components).sort(), ['ghost', 'hp', 'tag'])
  assert.throws(() => ecs.patch('missing', {add: {hp: {}}}), /Missing entity/)
  assert.throws(() => ecs.patch('e', null), TypeError)
})

test('link, get links, despawn clears links without dangling refs', () => {
  const ecs = store()
  ecs.spawn('a', {hp: {}})
  ecs.spawn('b', {tag: {}})
  ecs.spawn('c', {tag: {}})
  assert.deepEqual(ecs.link('a', 'owns', 'b'), {from: 'a', relation: 'owns', to: 'b'})
  ecs.link('a', 'owns', 'c')
  assert.deepEqual(ecs.get('a').links.out, [{relation: 'owns', to: 'c'}])
  assert.deepEqual(ecs.get('c').links.in, [{relation: 'owns', from: 'a'}])
  assert.throws(() => ecs.link('a', 'x', 'missing'), /Missing entity/)
  ecs.despawn('c')
  assert.deepEqual(ecs.snapshot().links, [])
  assert.throws(() => ecs.get('c'), /Missing entity/)
  assert.throws(() => ecs.despawn('c'), /Missing entity/)
})

test('snapshot is stable-sorted and restore is atomic', () => {
  const ecs = store()
  ecs.spawn('b', {tag: {}})
  ecs.spawn('a', {hp: {v: 1}, armor: {v: 4}})
  ecs.link('a', 'sees', 'b')
  const snap = ecs.snapshot()
  assert.deepEqual(
    snap.entities.map((e) => e.id),
    ['a', 'b'],
  )
  assert.deepEqual(Object.keys(snap.entities[0].components), ['armor', 'hp'])
  assert.equal(snap.version, 1)

  const other = store()
  other.spawn('keep', {hp: {}})
  const bad = {
    version: 1,
    entities: [{id: 'x', components: {armor: {}}}],
    links: [],
  }
  assert.throws(() => other.restore(bad), /Missing component: hp/)
  assert.deepEqual(other.snapshot().entities.map((e) => e.id), ['keep'])

  assert.throws(() => other.restore({version: 2, entities: [], links: []}), /Unsupported/)
  assert.throws(
    () =>
      other.restore({
        version: 1,
        entities: [{id: 'p', components: {hp: {}}}],
        links: [{from: 'p', relation: 'x', to: 'gone'}],
      }),
    /Missing entity: gone/,
  )
  assert.deepEqual(other.snapshot().entities.map((e) => e.id), ['keep'])

  const restored = other.restore(snap)
  assert.deepEqual(restored, snap)
  assert.deepEqual(other.explain('a').order, ['hp', 'armor'])
})

test('explain reports topo order and link ends', () => {
  const ecs = store()
  ecs.spawn('p', {armor: {}, hp: {v: 8}})
  ecs.spawn('q', {tag: {}})
  ecs.link('p', 'target', 'q')
  const info = ecs.explain('p')
  assert.deepEqual(info.components, ['armor', 'hp'])
  assert.deepEqual(info.order, ['hp', 'armor'])
  assert.deepEqual(info.requires.armor, ['hp'])
  assert.deepEqual(info.conflicts, [])
  assert.deepEqual(info.links.out, [{relation: 'target', to: 'q'}])
  assert.throws(() => ecs.explain('no'), /Missing entity/)
})

test('rejects non-JSON component values', () => {
  const ecs = store()
  assert.throws(() => ecs.spawn('a', {hp: {v: NaN}}), TypeError)
  assert.throws(() => ecs.spawn('a', {hp: {v: undefined}}), TypeError)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => ecs.spawn('a', {hp: cyclic}), TypeError)
})
