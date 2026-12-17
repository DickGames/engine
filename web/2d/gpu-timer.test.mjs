import test from 'node:test'
import assert from 'node:assert/strict'
import createGpuTimer, {createGpuTimer as named} from './gpu-timer.mjs'

function fakeGl({supported = true} = {}) {
  const state = {
    disjoint: false,
    lost: false,
    current: null,
    nextId: 1,
    live: new Map(),
  }
  const ext = supported
    ? {TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb}
    : null

  const gl = {
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    CURRENT_QUERY: 0x8865,
    state,
    getExtension(name) {
      return name === 'EXT_disjoint_timer_query_webgl2' ? ext : null
    },
    isContextLost() {
      return state.lost
    },
    getParameter(pname) {
      return ext && pname === ext.GPU_DISJOINT_EXT ? state.disjoint : null
    },
    getQuery(_target, pname) {
      return pname === gl.CURRENT_QUERY ? state.current : null
    },
    createQuery() {
      const query = {id: state.nextId++}
      state.live.set(query, {available: false, result: 0})
      return query
    },
    beginQuery(_target, query) {
      state.current = query
    },
    endQuery() {
      state.current = null
    },
    deleteQuery(query) {
      state.live.delete(query)
      if (state.current === query) state.current = null
    },
    getQueryParameter(query, pname) {
      const row = state.live.get(query)
      if (!row) return null
      if (pname === gl.QUERY_RESULT_AVAILABLE) return row.available
      if (pname === gl.QUERY_RESULT) return row.result
      return null
    },
    complete(query, ns) {
      const row = state.live.get(query)
      assert.ok(row, 'expected live query')
      row.available = true
      row.result = ns
    },
  }
  return gl
}

test('named and default exports match', () => {
  assert.equal(createGpuTimer, named)
})

test('unsupported GL returns supported false and no-ops', () => {
  const timer = createGpuTimer(null)
  assert.equal(timer.supported, false)
  timer.begin('pass')
  timer.end()
  assert.deepEqual(timer.poll(), [])
  timer.dispose()

  const bare = createGpuTimer({getExtension() { return null }})
  assert.equal(bare.supported, false)
  assert.deepEqual(bare.poll(), [])
})

test('begin/end/poll returns completed {label,ns} without blocking', () => {
  const gl = fakeGl()
  const timer = createGpuTimer(gl)
  assert.equal(timer.supported, true)

  timer.begin('shadow')
  const query = gl.state.current
  timer.end()
  assert.equal(gl.state.current, null)
  assert.deepEqual(timer.poll(), [])

  gl.complete(query, 1_500_000)
  assert.deepEqual(timer.poll(), [{label: 'shadow', ns: 1_500_000}])
  assert.deepEqual(timer.poll(), [])
  assert.equal(gl.state.live.size, 0)
  timer.dispose()
})

test('disjoint discards pending results', () => {
  const gl = fakeGl()
  const timer = createGpuTimer(gl)
  timer.begin('color')
  const query = gl.state.current
  timer.end()
  gl.complete(query, 99)
  gl.state.disjoint = true
  assert.deepEqual(timer.poll(), [])
  assert.equal(gl.state.live.size, 0)

  gl.state.disjoint = false
  timer.begin('again')
  timer.end()
  assert.equal(gl.state.live.size, 1)
  timer.dispose()
  assert.equal(gl.state.live.size, 0)
})

test('bounds the pending queue and cleans up on dispose', () => {
  const gl = fakeGl()
  const timer = createGpuTimer(gl)
  const started = []
  for (let i = 0; i < 10; i++) {
    timer.begin('q' + i)
    if (gl.state.current) {
      started.push(gl.state.current)
      timer.end()
    }
  }
  assert.equal(started.length, 8)
  assert.equal(gl.state.live.size, 8)

  timer.begin('overflow')
  assert.equal(gl.state.current, null)

  timer.dispose()
  assert.equal(gl.state.live.size, 0)
  timer.begin('after')
  assert.equal(gl.state.live.size, 0)
  assert.deepEqual(timer.poll(), [])
})
