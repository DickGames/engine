import test from 'node:test'
import assert from 'node:assert/strict'
import {createExtensions} from './extensions.mjs'

function plugin(id, setup, requires) {
  const p = {id, api: 1, setup}
  if (requires) p.requires = requires
  return p
}

function noop() {
  return () => {}
}

test('installs in stable topological order and lists ids', () => {
  const log = []
  const ext = createExtensions()
  ext.install(
    [
      plugin('c', () => { log.push('c'); return () => {} }, ['a', 'b']),
      plugin('a', () => { log.push('a'); return () => {} }),
      plugin('b', () => { log.push('b'); return () => {} }, ['a']),
      plugin('d', () => { log.push('d'); return () => {} }),
    ],
    {},
  )
  assert.deepEqual(log, ['a', 'b', 'c', 'd'])
  assert.deepEqual(ext.list(), ['a', 'b', 'c', 'd'])
})

test('accepts already installed dependencies', () => {
  const ext = createExtensions(1)
  ext.install([plugin('base', noop)], null)
  ext.install([plugin('child', noop, ['base'])], null)
  assert.deepEqual(ext.list(), ['base', 'child'])
})

test('rejects duplicates, incompatible api, missing refs, and cycles', () => {
  const ext = createExtensions(1)
  ext.install([plugin('a', noop)], {})

  assert.throws(
    () => ext.install([plugin('a', noop)], {}),
    /Duplicate plugin id: a/,
  )
  assert.throws(
    () =>
      ext.install(
        [plugin('x', noop), {id: 'x', api: 1, setup: noop}],
        {},
      ),
    /Duplicate plugin id: x/,
  )
  assert.throws(
    () => ext.install([{id: 'bad', api: 2, setup: noop}], {}),
    /Incompatible plugin api: bad/,
  )
  assert.throws(
    () => ext.install([plugin('y', noop, ['missing'])], {}),
    /Missing plugin: missing/,
  )
  assert.throws(
    () =>
      ext.install(
        [plugin('p', noop, ['q']), plugin('q', noop, ['p'])],
        {},
      ),
    /Cycle in plugin dependencies/,
  )
})

test('rolls back earlier setups when a later setup fails', () => {
  const live = []
  const ext = createExtensions()
  assert.throws(
    () =>
      ext.install(
        [
          plugin('a', () => {
            live.push('a')
            return () => {
              const i = live.indexOf('a')
              if (i !== -1) live.splice(i, 1)
            }
          }),
          plugin('b', () => {
            live.push('b')
            return () => {
              const i = live.indexOf('b')
              if (i !== -1) live.splice(i, 1)
            }
          }, ['a']),
          plugin('c', () => {
            throw new Error('boom')
          }, ['b']),
        ],
        {},
      ),
    /boom/,
  )
  assert.deepEqual(live, [])
  assert.deepEqual(ext.list(), [])
})

test('rolls back when setup returns a non-function disposer', () => {
  const live = []
  const ext = createExtensions()
  assert.throws(
    () =>
      ext.install(
        [
          plugin('ok', () => {
            live.push('ok')
            return () => {
              live.length = 0
            }
          }),
          plugin('bad', () => null),
        ],
        {},
      ),
    TypeError,
  )
  assert.deepEqual(live, [])
  assert.deepEqual(ext.list(), [])
})

test('prevents removing in-use plugins and removes leaves', () => {
  const gone = []
  const ext = createExtensions()
  ext.install(
    [
      plugin('a', () => () => gone.push('a')),
      plugin('b', () => () => gone.push('b'), ['a']),
    ],
    {},
  )
  assert.throws(() => ext.remove('a'), /Plugin in use: a/)
  assert.deepEqual(ext.list(), ['a', 'b'])
  ext.remove('b')
  assert.deepEqual(ext.list(), ['a'])
  ext.remove('a')
  assert.deepEqual(ext.list(), [])
  assert.deepEqual(gone, ['b', 'a'])
  assert.throws(() => ext.remove('a'), /Missing plugin: a/)
})

test('dispose runs disposers in reverse and stays robust', () => {
  const log = []
  const ext = createExtensions()
  ext.install(
    [
      plugin('a', () => () => log.push('a')),
      plugin('b', () => () => {
        log.push('b')
        throw new Error('dispose fail')
      }),
      plugin('c', () => () => log.push('c')),
    ],
    {},
  )
  ext.dispose()
  assert.deepEqual(log, ['c', 'b', 'a'])
  ext.dispose()
  assert.deepEqual(log, ['c', 'b', 'a'])
  assert.throws(() => ext.list(), /Extensions disposed/)
  assert.throws(() => ext.install([], {}), /Extensions disposed/)
  assert.throws(() => ext.remove('a'), /Extensions disposed/)
})
