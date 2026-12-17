import test from 'node:test'
import assert from 'node:assert/strict'
import createDirector, {createDirector as named} from './director.mjs'

function mockLoad(factory) {
  return (id, signal) => factory(id, signal)
}

function scene(id) {
  let released = false
  const pauseReasons = []
  const resumeReasons = []
  return {
    id,
    pauseReasons,
    resumeReasons,
    pause(reason) {
      pauseReasons.push(reason)
    },
    resume(reason) {
      resumeReasons.push(reason)
    },
    dispose() {
      if (released) throw new Error('dispose twice: ' + id)
      released = true
    },
    get released() {
      return released
    },
  }
}

test('named and default exports match', () => {
  assert.equal(createDirector, named)
})

test('rejects missing load', () => {
  assert.throws(() => createDirector({}), TypeError)
})

test('replace sets current and stack copy', async () => {
  const director = createDirector({
    load: mockLoad(async (id) => scene(id)),
  })
  const got = await director.replace('a')
  assert.equal(got, director.current)
  assert.equal(got.released, false)
  assert.equal(director.current.id, 'a')
  assert.equal(director.stack.length, 1)
  const copy = director.stack
  assert.notEqual(copy, director.stack)
  copy.push({})
  assert.equal(director.stack.length, 1)
  assert.equal(director.pop(), got)
  director.dispose()
  assert.equal(director.current, null)
  assert.ok(got.released)
})

test('push pauses covered until pop resumes', async () => {
  const director = createDirector({
    load: mockLoad(async (id) => scene(id)),
  })
  await director.replace('base')
  const base = director.current
  await director.push('modal')
  assert.deepEqual(base.pauseReasons, ['overlay'])
  assert.equal(director.stack.map((s) => s.id).join(','), 'base,modal')
  const modal = director.pop()
  assert.equal(modal.id, 'modal')
  assert.ok(modal.released)
  assert.deepEqual(base.resumeReasons, ['overlay'])
  assert.equal(director.current.id, 'base')
  director.dispose()
  assert.ok(base.released)
})

test('concurrent replace aborts earlier load and resolves stale with null', async () => {
  const gates = new Map()
  const director = createDirector({
    load: mockLoad((id) => {
      return new Promise((resolve) => {
        gates.set(id, (inst) => resolve(inst))
      })
    }),
  })
  const slowP = director.replace('slow')
  const fastP = director.replace('fast')
  const slowInst = scene('slow')
  const fastInst = scene('fast')
  gates.get('slow')(slowInst)
  gates.get('fast')(fastInst)
  assert.equal(await slowP, null)
  assert.ok(slowInst.released)
  assert.equal(await fastP, fastInst)
  assert.equal(director.current.id, 'fast')
  director.dispose()
})

test('failing load preserves active stack', async () => {
  const director = createDirector({
    load: mockLoad(async (id) => {
      if (id === 'bad') throw new Error('load failed')
      return scene(id)
    }),
  })
  await director.replace('ok')
  const kept = director.current
  await assert.rejects(director.replace('bad'), /load failed/)
  assert.equal(director.current, kept)
  assert.equal(director.current.id, 'ok')
  await assert.rejects(director.push('bad'), /load failed/)
  assert.equal(director.stack.length, 1)
  assert.equal(director.pop(), kept)
  director.dispose()
})

test('pop during inflight push abandons overlay load', async () => {
  let resolveLoad
  const director = createDirector({
    load: mockLoad(
      id => id === 'base' ? scene(id) :
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
    ),
  })
  await director.replace('base')
  const base = director.current
  const pending = director.push('overlay')
  director.pop()
  const orphan = scene('overlay')
  resolveLoad(orphan)
  assert.equal(await pending, null)
  assert.ok(orphan.released)
  assert.equal(director.current, base)
  assert.deepEqual(base.pauseReasons, [])
  director.dispose()
})

test('dispose releases stack exactly once', async () => {
  const director = createDirector({
    load: mockLoad(async (id) => scene(id)),
  })
  await director.replace('a')
  await director.push('b')
  const instances = director.stack.slice()
  director.dispose()
  for (const inst of instances) assert.ok(inst.released)
  assert.equal(director.current, null)
  assert.equal(director.stack.length, 0)
  director.dispose()
  assert.throws(() => director.replace('z'), /disposed/)
})