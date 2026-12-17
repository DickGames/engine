import test from 'node:test'
import assert from 'node:assert/strict'
import {createLoop} from './loop.mjs'

function harness(options = {}) {
  const page = new EventTarget()
  page.hidden = false
  const focus = new EventTarget()
  const updates = []
  const draws = []
  const loop = createLoop({
    page,
    focus,
    update: dt => updates.push(dt),
    draw: a => draws.push(a),
    ...options,
  })
  return {loop, page, focus, updates, draws}
}

test('rejects invalid mode, stepMs and maxCatchup', () => {
  assert.throws(() => createLoop({mode: 'raf'}), RangeError)
  assert.throws(() => createLoop({stepMs: 0}), RangeError)
  assert.throws(() => createLoop({stepMs: NaN}), RangeError)
  assert.throws(() => createLoop({maxCatchup: 0}), RangeError)
  assert.throws(() => createLoop({maxCatchup: 1.5}), RangeError)
  assert.throws(() => createLoop({update: 1}), TypeError)
  assert.throws(() => createLoop({draw: 1}), TypeError)
})

test('event mode draws only after invalidate and uses external ms clock', () => {
  const {loop, updates, draws} = harness({mode: 'event', stepMs: 16})
  assert.equal(loop.tick(0), true)
  assert.deepEqual(updates, [0])
  assert.deepEqual(draws, [1])
  assert.equal(loop.tick(16), false)
  assert.equal(updates.length, 1)
  loop.invalidate()
  assert.equal(loop.tick(40), true)
  assert.equal(updates[1], 40)
  assert.deepEqual(draws, [1, 1])
  assert.equal(loop.alpha, 1)
  assert.equal(loop.steps, 0)
})

test('fixed mode advances with bounded catch-up and interpolation alpha', () => {
  const {loop, updates, draws} = harness({
    mode: 'fixed',
    stepMs: 10,
    maxCatchup: 3,
  })
  assert.equal(loop.tick(0), true)
  assert.deepEqual(updates, [])
  assert.deepEqual(draws, [0])
  assert.equal(loop.tick(25), true)
  assert.deepEqual(updates, [10, 10])
  assert.equal(loop.steps, 2)
  assert.equal(loop.alpha, 0.5)
  assert.equal(draws.at(-1), 0.5)
  // Long stall clamps to maxCatchup steps; leftover stays for alpha.
  assert.equal(loop.tick(10_000), true)
  assert.equal(loop.steps, 3)
  assert.equal(updates.length, 5)
  assert.ok(loop.alpha >= 0 && loop.alpha < 1)
})

test('pause reasons stack; clearing the last reason resets the clock', () => {
  const {loop, updates} = harness({mode: 'fixed', stepMs: 10, maxCatchup: 8})
  loop.tick(0)
  loop.pause('menu')
  assert.equal(loop.paused, true)
  assert.deepEqual(loop.reasons(), ['menu'])
  assert.throws(() => loop.pause(''), TypeError)
  loop.pause('ad')
  assert.equal(loop.tick(500), false)
  assert.deepEqual(updates, [])
  loop.resume('menu')
  assert.equal(loop.paused, true)
  assert.equal(loop.tick(600), false)
  loop.resume('ad')
  assert.equal(loop.paused, false)
  // Baseline after resume: no catch-up burst from paused wall time.
  assert.equal(loop.tick(700), true)
  assert.deepEqual(updates, [])
  assert.equal(loop.tick(720), true)
  assert.deepEqual(updates, [10, 10])
  loop.resume('missing')
  assert.equal(loop.paused, false)
})

test('visibility and focus bind, pause separately, and clean up on dispose', () => {
  const {loop, page, focus, updates} = harness({
    mode: 'fixed',
    stepMs: 10,
    maxCatchup: 8,
  })
  loop.tick(0)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(loop.reasons().sort(), ['hidden'])
  assert.equal(loop.tick(200), false)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(loop.paused, false)
  assert.equal(loop.tick(300), true)
  assert.deepEqual(updates, [])

  focus.dispatchEvent(new Event('blur'))
  assert.deepEqual(loop.reasons(), ['blur'])
  loop.pause('menu')
  focus.dispatchEvent(new Event('focus'))
  assert.deepEqual(loop.reasons(), ['menu'])
  loop.resume('menu')
  assert.equal(loop.paused, false)

  const seen = []
  page.addEventListener('visibilitychange', () => seen.push('v'))
  focus.addEventListener('blur', () => seen.push('b'))
  loop.dispose()
  assert.equal(loop.disposed, true)
  assert.equal(loop.tick(400), false)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  focus.dispatchEvent(new Event('blur'))
  assert.deepEqual(seen, ['v', 'b'])
  assert.deepEqual(loop.reasons(), [])
  loop.dispose()
})

test('stop freezes the loop; start restores without inheriting stale time', () => {
  const {loop, updates} = harness({mode: 'fixed', stepMs: 10, maxCatchup: 8})
  loop.tick(0)
  loop.tick(30)
  assert.deepEqual(updates, [10, 10, 10])
  loop.stop()
  assert.equal(loop.stopped, true)
  assert.equal(loop.tick(10_000), false)
  assert.equal(updates.length, 3)
  loop.start()
  assert.equal(loop.stopped, false)
  assert.equal(loop.tick(20_000), true)
  assert.equal(updates.length, 3)
  assert.equal(loop.tick(20_015), true)
  assert.deepEqual(updates, [10, 10, 10, 10])
})

test('event mode wakes once after the last pause reason clears', () => {
  const {loop, draws} = harness({mode: 'event'})
  loop.tick(0)
  draws.length = 0
  loop.pause('menu')
  loop.invalidate()
  assert.equal(loop.tick(50), false)
  loop.resume('menu')
  assert.equal(loop.tick(60), true)
  assert.deepEqual(draws, [1])
  assert.equal(loop.tick(70), false)
})

test('event mode elapsed spans actual updates, not idle ticks', () => {
  const {loop, updates} = harness({mode: 'event'})
  assert.equal(loop.tick(100), true)
  assert.equal(loop.tick(150), false)
  assert.equal(loop.tick(180), false)
  loop.invalidate()
  assert.equal(loop.tick(250), true)
  assert.deepEqual(updates, [0, 150])
})

test('stop, pause and dispose inside update cancel pending fixed steps', () => {
  for (const action of ['stop', 'pause', 'dispose']) {
    const updates = []
    const page = new EventTarget()
    page.hidden = false
    const focus = new EventTarget()
    let loop
    loop = createLoop({
      mode: 'fixed',
      stepMs: 10,
      maxCatchup: 8,
      page,
      focus,
      update: () => {
        updates.push(1)
        if (updates.length === 1) {
          if (action === 'stop') loop.stop()
          else if (action === 'pause') loop.pause('cut')
          else loop.dispose()
        }
      },
    })
    loop.tick(0)
    assert.equal(loop.tick(50), true)
    assert.deepEqual(updates, [1])
    assert.equal(loop.steps, 1)
  }
})
