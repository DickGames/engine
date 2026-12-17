import test from 'node:test'
import assert from 'node:assert/strict'
import {createPrefabs} from './prefabs.mjs'

const templates = {
  npc: {components: {hp: {v: 10}, tag: {}}},
  guard: {extends: 'npc', components: {guard: {post: 'gate'}}},
  merchant: {
    extends: 'guard',
    components: {merchant: {stall: 'north'}},
    remove: ['guard'],
  },
  pair: {
    members: {
      actor: {extends: 'merchant'},
      stall: {components: {mark: {}}},
    },
    links: [{from: 'actor', relation: 'tends', to: 'stall'}],
  },
}

function store(extra = {}) {
  return createPrefabs({max: 8, templates, ...extra})
}

test('rejects bad definitions: unknown fields, missing extends, cycles, unsafe', () => {
  assert.throws(() => createPrefabs(null), TypeError)
  assert.throws(() => createPrefabs([]), TypeError)
  assert.throws(() => createPrefabs({templates: null}), TypeError)
  assert.throws(() => createPrefabs({max: 0, templates: {}}), RangeError)
  assert.throws(
    () => createPrefabs({templates: {a: {extends: 'gone'}}}),
    /Missing extends/,
  )
  assert.throws(
    () =>
      createPrefabs({
        templates: {
          a: {extends: 'b', components: {x: {}}},
          b: {extends: 'a', components: {y: {}}},
        },
      }),
    /Cycle in template extends/,
  )
  assert.throws(
    () => createPrefabs({templates: {a: {nope: true}}}),
    /unknown field/,
  )
  assert.throws(
    () => createPrefabs({templates: JSON.parse('{"__proto__":{}}')}),
    /unsafe/i,
  )
  assert.throws(
    () =>
      createPrefabs({
        templates: {
          g: {members: {a: {components: {}}}, links: [{from: 'a', relation: 'x', to: 'b'}]},
        },
      }),
    /unknown member/,
  )
  assert.throws(
    () =>
      createPrefabs({
        templates: {
          leaf: {components: {a: {}}},
          g: {extends: 'leaf', members: {a: {components: {}}}},
        },
      }),
    /members only/,
  )
})

test('resolve applies extends, overrides, remove; no caller mutation', () => {
  const p = store()
  const input = {v: 10}
  const defs = {
    max: 4,
    templates: {
      base: {components: {hp: input}},
      child: {extends: 'base', components: {armor: {v: 1}}, remove: ['tag']},
    },
  }
  const q = createPrefabs(defs)
  // tag never present; ensure remove of missing is fine via merchant path
  const r = p.resolve('merchant')
  assert.deepEqual(r.components, {
    hp: {v: 10},
    merchant: {stall: 'north'},
    tag: {},
  })
  assert.deepEqual(q.resolve('child').components, {armor: {v: 1}, hp: {v: 10}})
  const base = q.resolve('base')
  input.v = 99
  r.components.hp.v = 1
  base.components.hp.v = 2
  assert.deepEqual(q.resolve('base').components.hp, {v: 10})
  assert.deepEqual(p.resolve('merchant').components.hp, {v: 10})

  const group = p.resolve('pair')
  assert.deepEqual(Object.keys(group.members).sort(), ['actor', 'stall'])
  assert.deepEqual(group.members.actor.merchant, {stall: 'north'})
  assert.equal(group.members.actor.guard, undefined)
  assert.deepEqual(group.links, [{from: 'actor', relation: 'tends', to: 'stall'}])
})

test('spawn linked groups in two scenes, cross-scene refs, unload cleans links', () => {
  const p = store()
  p.loadScene('yard')
  p.loadScene('dock')
  const pair = p.spawn('yard', 'pair')
  const guard = p.spawn('dock', 'guard')
  assert.deepEqual(Object.keys(pair.members).sort(), ['actor', 'stall'])
  assert.deepEqual(p.linksOf(pair.members.actor).out, [
    {relation: 'tends', to: pair.members.stall},
  ])

  const cross = p.link(pair.members.actor, 'sees', guard.members.root)
  assert.deepEqual(cross.from, pair.members.actor)
  assert.deepEqual(p.linksOf(guard.members.root).in, [
    {relation: 'sees', from: pair.members.actor},
  ])

  const before = p.snapshot()
  assert.deepEqual(before.scenes, ['dock', 'yard'])
  assert.equal(before.entities.length, 3)

  p.unloadScene('dock')
  assert.throws(() => p.get(guard.members.root), /Stale prefab handle/)
  assert.deepEqual(p.linksOf(pair.members.actor).out, [
    {relation: 'tends', to: pair.members.stall},
  ])
  assert.equal(p.linksOf(pair.members.actor).out.find((l) => l.relation === 'sees'), undefined)
  assert.deepEqual(p.scenes(), ['yard'])
  assert.equal(p.list().length, 2)
  assert.deepEqual(before.scenes, ['dock', 'yard'])
})

test('bounded pool recycles slots; stale generations rejected', () => {
  const p = createPrefabs({
    max: 2,
    templates: {
      a: {components: {tag: {n: 1}}},
      b: {components: {tag: {n: 2}}},
    },
  })
  p.loadScene('s')
  const first = p.spawn('s', 'a')
  const second = p.spawn('s', 'b')
  assert.throws(() => p.spawn('s', 'a'), /capacity/)
  const stale = {...first.members.root}
  p.despawn(first.members.root)
  assert.throws(() => p.get(stale), /Stale prefab handle/)
  assert.throws(() => p.record(stale), /Stale/)
  assert.throws(() => p.link(stale, 'x', second.members.root), /Stale/)
  assert.equal(p.available(), 1)
  const again = p.spawn('s', 'a')
  assert.equal(again.members.root.index, stale.index)
  assert.notEqual(again.members.root.generation, stale.generation)
  assert.throws(() => p.despawn(stale), /Stale/)
})

test('record returns plain components for createComponents; list stable', () => {
  const p = store()
  p.loadScene('a')
  p.loadScene('b')
  p.spawn('b', 'guard')
  const g = p.spawn('a', 'merchant')
  const rec = p.record(g.members.root)
  rec.hp.v = 1
  assert.deepEqual(p.get(g.members.root).components.hp, {v: 10})
  assert.deepEqual(Object.keys(rec).sort(), ['hp', 'merchant', 'tag'])
  const ids = p.list().map((e) => e.scene + '/' + e.localId)
  assert.deepEqual(ids, ['a/root', 'b/root'])
  assert.deepEqual(
    p.list('b').map((e) => e.template),
    ['guard'],
  )
})

test('snapshot is JSON-roundtrippable, stable, restore atomic on failure', () => {
  const p = store()
  p.loadScene('yard')
  p.loadScene('dock')
  const pair = p.spawn('yard', 'pair')
  const guard = p.spawn('dock', 'guard')
  p.link(guard.members.root, 'watches', pair.members.actor)
  const snap = p.snapshot()
  assert.equal(snap.version, 1)
  assert.deepEqual(
    snap.entities.map((e) => e.scene + ':' + e.localId),
    ['dock:root', 'yard:actor', 'yard:stall'],
  )
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap)

  const other = store()
  other.loadScene('keep')
  other.spawn('keep', 'npc')
  const kept = other.snapshot()
  assert.throws(
    () =>
      other.restore({
        ...snap,
        links: [
          ...snap.links,
          {
            from: {index: 0, generation: 0},
            relation: 'x',
            to: {index: 99, generation: 0},
          },
        ],
      }),
    /stale|out of range|Link/i,
  )
  assert.deepEqual(other.snapshot().scenes, kept.scenes)
  assert.deepEqual(
    other.snapshot().entities.map((e) => e.localId),
    ['root'],
  )

  const restored = other.restore(snap)
  assert.deepEqual(restored, snap)
  assert.deepEqual(other.scenes(), ['dock', 'yard'])
  assert.equal(other.list().length, 3)
})

test('despawn frees whole group and rejects invalid scene ops', () => {
  const p = store()
  assert.throws(() => p.spawn('missing', 'npc'), /not loaded/)
  p.loadScene('yard')
  assert.throws(() => p.loadScene('yard'), /already loaded/)
  const pair = p.spawn('yard', 'pair')
  const actor = pair.members.actor
  const stall = pair.members.stall
  p.despawn(actor)
  assert.throws(() => p.get(actor), /Stale/)
  assert.throws(() => p.get(stall), /Stale/)
  assert.equal(p.list('yard').length, 0)
  assert.equal(p.available(), 8)
})
