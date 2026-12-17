import test from 'node:test'
import assert from 'node:assert/strict'
import { planPasses, runPasses } from './render-graph.mjs'

const depth = { id: 'depth', reads: [], writes: ['depth'] }
const shade = { id: 'shade', reads: ['depth'], writes: ['color'] }
const blit = { id: 'blit', reads: ['color'], writes: ['frame'] }

test('planPasses validates inputs', () => {
  assert.throws(() => planPasses(null), TypeError)
  assert.throws(() => planPasses([{ id: '', reads: [], writes: [] }]), TypeError)
  assert.throws(() => planPasses([{ id: 'a', reads: null, writes: [] }]), TypeError)
  assert.throws(() => planPasses([{ id: 'a', reads: [], writes: null }]), TypeError)
  assert.throws(() => planPasses([], null), TypeError)
  assert.throws(() => planPasses([], [], null), TypeError)
  assert.throws(() => planPasses([], [], ['a', 'a']), /duplicate/)
  assert.throws(
    () => planPasses([{ id: 'a', reads: ['x'], writes: ['x'] }]),
    /feedback/,
  )
})

test('planPasses: topo order, stable ties, no caller mutation, JSON-safe', () => {
  const passes = [blit, shade, depth]
  const before = JSON.stringify(passes)
  const plan = planPasses(passes)
  assert.equal(JSON.stringify(passes), before)
  assert.deepEqual(plan.order, ['depth', 'shade', 'blit'])
  assert.deepEqual(plan.produced, ['color', 'depth', 'frame'])
  assert.deepEqual(plan.external, [])
  assert.equal(JSON.parse(JSON.stringify(plan)).order[0], 'depth')

  const tied = planPasses([
    { id: 'b', reads: [], writes: ['x'] },
    { id: 'a', reads: [], writes: ['y'] },
  ])
  assert.deepEqual(tied.order, ['a', 'b'])
})

test('planPasses: external inputs, fallback, capabilities', () => {
  const plan = planPasses(
    [
      {
        id: 'lit',
        reads: ['scene'],
        writes: ['color'],
        requires: ['msaa'],
        fallback: { id: 'flat', reads: ['scene'], writes: ['color'] },
      },
    ],
    [],
    ['scene'],
  )
  assert.deepEqual(plan.order, ['flat'])
  assert.deepEqual(plan.external, ['scene'])
  assert.deepEqual(plan.passes[0].writes, ['color'])

  const lit = planPasses(
    [
      {
        id: 'lit',
        reads: ['scene'],
        writes: ['color'],
        requires: ['msaa'],
        fallback: { id: 'flat', reads: ['scene'], writes: ['color'] },
      },
    ],
    ['msaa'],
    ['scene'],
  )
  assert.deepEqual(lit.order, ['lit'])
})

test('planPasses rejects cycles, duplicate outputs, missing input, unsupported', () => {
  assert.throws(
    () =>
      planPasses([
        { id: 'a', reads: ['y'], writes: ['x'] },
        { id: 'b', reads: ['x'], writes: ['y'] },
      ]),
    /cycle/,
  )
  assert.throws(
    () =>
      planPasses([
        { id: 'a', reads: [], writes: ['x'] },
        { id: 'b', reads: [], writes: ['x'] },
      ]),
    /duplicate output/,
  )
  assert.throws(
    () => planPasses([{ id: 'a', reads: ['missing'], writes: ['x'] }]),
    /missing input/,
  )
  assert.throws(
    () =>
      planPasses([{ id: 'a', reads: [], writes: ['x'], requires: ['gpu'] }], []),
    /unsupported/,
  )
  assert.throws(
    () =>
      planPasses([
        { id: 'a', reads: [], writes: ['x'] },
        { id: 'a', reads: [], writes: ['y'] },
      ]),
    /duplicate pass/,
  )
})

test('runPasses executes real pipeline and preserves caller resources', () => {
  const plan = planPasses([depth, shade, blit])
  const resources = {}
  const before = JSON.stringify(resources)
  const log = []
  const out = runPasses(plan, resources, {
    depth() {
      log.push('depth')
      return { depth: { z: 1 } }
    },
    shade(inputs) {
      log.push('shade')
      assert.equal(inputs.depth.z, 1)
      return { color: { rgb: inputs.depth.z * 2 } }
    },
    blit(inputs) {
      log.push('blit')
      return { frame: { px: inputs.color.rgb } }
    },
  })
  assert.equal(JSON.stringify(resources), before)
  assert.deepEqual(log, ['depth', 'shade', 'blit'])
  assert.deepEqual(out.frame, { px: 2 })
  assert.equal(out.depth.z, 1)
  assert.equal(out.color.rgb, 2)
})

test('runPasses disposes intermediates on failure', () => {
  const disposed = []
  const plan = planPasses([
    { id: 'a', reads: [], writes: ['tmp'] },
    { id: 'b', reads: ['tmp'], writes: ['out'] },
  ])
  assert.throws(
    () =>
      runPasses(plan, {}, {
        a() {
          return {
            tmp: {
              id: 'tmp',
              dispose() {
                disposed.push('tmp')
              },
            },
          }
        },
        b() {
          throw new Error('boom')
        },
      }),
    /boom/,
  )
  assert.deepEqual(disposed, ['tmp'])
})

test('runPasses validates plan, resources, handlers', () => {
  const plan = planPasses([{ id: 'a', reads: ['in'], writes: ['out'] }], [], ['in'])
  assert.throws(() => runPasses(null, { in: 1 }, { a: () => ({ out: 1 }) }), TypeError)
  assert.throws(() => runPasses(plan, null, { a: () => ({ out: 1 }) }), TypeError)
  assert.throws(() => runPasses(plan, { in: 1 }, null), TypeError)
  assert.throws(() => runPasses(plan, {}, { a: () => ({ out: 1 }) }), /missing resource/)
  assert.throws(() => runPasses(plan, { in: 1 }, {}), /missing handler/)
  assert.throws(
    () => runPasses(plan, { in: 1 }, { a: () => ({}) }),
    /missing write/,
  )
})
