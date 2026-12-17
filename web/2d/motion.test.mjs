import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPlayer,
  tween,
  props,
  spriteClip,
  seq,
  par,
  mark,
  markers,
  easeInOutQuad,
} from './motion.mjs'

test('rejects invalid track, duration, speed and callbacks', () => {
  assert.throws(() => createPlayer(null), TypeError)
  assert.throws(() => tween(-1, () => {}), RangeError)
  assert.throws(() => tween(10, 1), TypeError)
  assert.throws(() => props(10, {}, {x: 0}), RangeError)
  assert.throws(() => props(10, {x: [0, 1, 2]}, {}), TypeError)
  assert.throws(() => spriteClip([], 10, () => {}), RangeError)
  assert.throws(() => spriteClip([1], [1, 2], () => {}), RangeError)
  assert.throws(() => mark(''), TypeError)
  assert.throws(() => markers(tween(1, () => {}), 'x'), TypeError)
  assert.throws(() => seq(), RangeError)
  assert.throws(() => par(), RangeError)
  assert.throws(() => createPlayer(tween(1, () => {}), {speed: 0}), RangeError)
  assert.throws(() => createPlayer(tween(1, () => {}), {onEnd: 1}), TypeError)
  assert.throws(() => createPlayer(tween(1, () => {}), {onMarker: 1}), TypeError)
})

test('tween and props interpolate using external ms clock', () => {
  const log = []
  const p = createPlayer(
    tween(100, (e, t) => log.push([e, t])),
    {speed: 1},
  )
  assert.equal(p.advance(0).active, true)
  assert.equal(log.length, 1)
  assert.equal(log[0][1], 0)
  p.advance(50)
  assert.ok(log.at(-1)[1] > 0 && log.at(-1)[1] < 1)
  p.advance(100)
  assert.equal(p.finished, true)
  assert.equal(p.advance(200).active, false)

  const target = {x: 0, y: 10}
  const q = createPlayer(props(40, {x: [0, 20], y: [10, 0]}, target, easeInOutQuad))
  q.advance(0)
  q.advance(20)
  assert.equal(target.x, 10)
  q.advance(40)
  assert.equal(target.x, 20)
  assert.equal(target.y, 0)
})

test('spriteClip walks atlas frames by per-frame durations', () => {
  const seen = []
  const frames = [
    [0, 0, 8, 8],
    [8, 0, 8, 8],
    [16, 0, 8, 8],
  ]
  const p = createPlayer(
    spriteClip(frames, [30, 20, 50], (i, rect) => seen.push([i, rect[0]])),
  )
  p.advance(0)
  assert.deepEqual(seen.at(-1), [0, 0])
  p.advance(35)
  assert.deepEqual(seen.at(-1), [1, 8])
  p.advance(100)
  assert.deepEqual(seen.at(-1), [2, 16])
  assert.equal(p.duration, 100)
  p.advance(100)
  assert.equal(p.finished, true)
})

test('seq and par compose duration and playback', () => {
  const order = []
  const root = seq(
    tween(30, () => order.push('a')),
    par(tween(20, () => order.push('b1')), tween(40, () => order.push('b2'))),
    tween(10, () => order.push('c')),
  )
  assert.equal(root.duration, 80)
  const p = createPlayer(root)
  p.advance(0)
  p.advance(30)
  p.advance(70)
  assert.ok(order.includes('a'))
  assert.ok(order.includes('b1'))
  assert.ok(order.includes('b2'))
  p.advance(80)
  assert.equal(p.finished, true)
  assert.ok(order.includes('c'))
})

test('markers fire once when crossed forward; seek and skip omit them', () => {
  const hits = []
  const track = markers(
    seq(tween(50, () => {}), tween(50, () => {})),
    [[25, 'mid'], [80, 'late']],
  )
  const p = createPlayer(track, {onMarker: ({name}) => hits.push(name)})
  p.advance(0)
  p.advance(30)
  assert.deepEqual(hits, ['mid'])
  p.seek(10)
  assert.deepEqual(hits, ['mid'])
  p.advance(60)
  assert.deepEqual(hits, ['mid', 'mid'])
  p.advance(100)
  assert.deepEqual(hits, ['mid', 'mid', 'late'])

  const seqMarks = []
  const q = createPlayer(
    seq(tween(20, () => {}), mark('step'), tween(20, () => {})),
    {onMarker: ({name}) => seqMarks.push(name)},
  )
  q.advance(0)
  q.advance(25)
  assert.deepEqual(seqMarks, ['step'])
  const skipped = []
  const r = createPlayer(
    markers(tween(100, () => {}), [[40, 'nope']]),
    {onMarker: ({name}) => skipped.push(name)},
  )
  r.advance(0)
  r.skip()
  assert.deepEqual(skipped, [])
  assert.equal(r.skipped, true)
})

test('pause and resume freeze timeline without catch-up burst', () => {
  const vals = []
  const p = createPlayer(tween(100, (_e, t) => vals.push(t)))
  p.advance(0)
  p.advance(40)
  p.pause()
  p.advance(10_000)
  assert.ok(vals.at(-1) < 0.5)
  p.resume()
  p.advance(10_060)
  assert.ok(vals.at(-1) < 0.5)
  p.advance(10_160)
  assert.equal(p.finished, true)
})

test('cancel and end fire exactly once', () => {
  const ends = []
  const a = createPlayer(tween(50, () => {}), {onEnd: e => ends.push(['a', e.reason])})
  a.advance(0)
  a.cancel()
  a.cancel()
  a.skip()
  assert.deepEqual(ends, [['a', 'cancel']])

  const b = createPlayer(tween(50, () => {}), {onEnd: e => ends.push(['b', e.reason])})
  b.advance(0)
  b.advance(50)
  b.advance(100)
  assert.deepEqual(ends, [['a', 'cancel'], ['b', 'complete']])

  const c = createPlayer(tween(50, () => {}), {onEnd: e => ends.push(['c', e.reason])})
  c.skip()
  c.advance(0)
  assert.deepEqual(ends, [['a', 'cancel'], ['b', 'complete'], ['c', 'skip']])
})

test('seek clamps and completes at duration; negative advance clock resets', () => {
  const log = []
  const p = createPlayer(tween(40, (_e, t) => log.push(t)))
  p.seek(200)
  assert.equal(p.finished, true)
  assert.equal(log.at(-1), 1)

  const q = createPlayer(tween(100, () => {}))
  q.advance(0); q.advance(100)
  q.seek(10)
  assert.equal(q.time, 100)
  assert.equal(q.finished, true)

  const r = createPlayer(tween(100, (_e, t) => log.push('r' + t)))
  r.advance(50)
  r.advance(40)
  const before = r.time
  r.advance(20)
  assert.ok(r.time >= before)
})

test('advance ignores non-finite now while staying active', () => {
  const p = createPlayer(tween(100, () => {}))
  p.advance(0)
  const snap = p.time
  p.advance(Number.NaN)
  assert.equal(p.time, snap)
  assert.equal(p.active, true)
})

test('zero-duration tween completes on first advance', () => {
  let called = 0
  const ends = []
  const p = createPlayer(tween(0, () => called++), {onEnd: () => ends.push(1)})
  p.advance(0)
  assert.equal(called, 1)
  assert.equal(p.finished, true)
  assert.deepEqual(ends, [1])
})

test('constant frameMs and parallel marks at track start', () => {
  const frames = []
  const p = createPlayer(spriteClip([[1], [2]], 25, i => frames.push(i)))
  assert.equal(p.duration, 50)
  p.advance(0)
  p.advance(30)
  assert.deepEqual(frames, [0, 1])

  const names = []
  const q = createPlayer(
    par(mark('go'), tween(30, () => {})),
    {onMarker: ({name}) => names.push(name)},
  )
  q.advance(0)
  q.advance(1)
  assert.deepEqual(names, ['go'])
})