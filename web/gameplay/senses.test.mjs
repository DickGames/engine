import test from 'node:test'
import assert from 'node:assert/strict'
import { createSenses } from './senses.mjs'

const guard = { id: 'guard', position: [0, 2], direction: [1, 0], range: 30, hearing: 40, fov: Math.PI }

function scene() {
  const s = createSenses({ cellSize: 4, light: 1, weather: 0, ttl: 10 })
  // Corridor walls with a doorway at y∈[1,3]; door fills the gap when closed.
  s.setObstacle({ id: 'wall-a', min: [4, -2], max: [5, 1], opacity: 1, attenuation: 0.4 })
  s.setObstacle({ id: 'wall-b', min: [4, 3], max: [5, 6], opacity: 1, attenuation: 0.4 })
  s.setObstacle({ id: 'door', min: [4, 1], max: [5, 3], opacity: 1, attenuation: 0.5 })
  s.setSource({ id: 'thief', position: [10, 2], noise: 1, light: 1 })
  return s
}

test('rejects invalid options, obstacles, sources, and observers', () => {
  assert.throws(() => createSenses({ cellSize: 0 }), RangeError)
  assert.throws(() => createSenses({ light: 2 }), RangeError)
  assert.throws(() => createSenses({ weather: -0.1 }), RangeError)
  assert.throws(() => createSenses({ ttl: -1 }), RangeError)
  const s = createSenses()
  assert.throws(() => s.setObstacle(null), TypeError)
  assert.throws(() => s.setObstacle({ id: '', min: [0, 0], max: [1, 1] }), TypeError)
  assert.throws(() => s.setObstacle({ id: 'a', min: [1, 0], max: [0, 1] }), RangeError)
  assert.throws(() => s.setObstacle({ id: 'a', min: [0, 0], max: [1, 1], opacity: 2 }), RangeError)
  assert.throws(() => s.setSource({ id: 'x', position: [0] }), TypeError)
  assert.throws(() => s.setSource({ id: 'x', position: [NaN, 0] }), TypeError)
  assert.throws(() => s.listSight(null), TypeError)
  assert.throws(() => s.listSight({ id: 'g', position: [0, 0], range: -1 }), RangeError)
  assert.throws(() => s.moveObstacle('missing', { min: [0, 0], max: [1, 1] }), RangeError)
  assert.throws(() => s.setObstacle({ id: '__proto__', min: [0, 0], max: [1, 1] }), Error)
})

test('does not mutate caller inputs', () => {
  const s = createSenses()
  const obs = { id: 'wall', min: [0, 0], max: [1, 2], opacity: 1, attenuation: 0.2 }
  const src = { id: 'a', position: [3, 1], noise: 0.8, light: 0.9 }
  s.setObstacle(obs)
  s.setSource(src)
  obs.min[0] = 99
  src.position[0] = 99
  assert.deepEqual(s.getObstacle('wall').min, [0, 0])
  assert.deepEqual(s.getSource('a').position, [3, 1])
  const observer = { id: 'g', position: [0, 1], range: 20 }
  const beforeOb = JSON.stringify(observer)
  s.listSight(observer)
  assert.equal(JSON.stringify(observer), beforeOb)
})

test('blocked vision through opaque wall; sound passes with attenuation', () => {
  const s = scene()
  const sight = s.listSight(guard)
  assert.deepEqual(sight, [])
  const sound = s.listSound(guard)
  assert.equal(sound.length, 1)
  assert.equal(sound[0].id, 'thief')
  assert.equal(sound[0].kind, 'sound')
  assert.equal(sound[0].remembered, false)
  assert.equal(sound[0].source, 'thief')
  assert.ok(sound[0].confidence > 0 && sound[0].confidence < 1)
  assert.ok(sound[0].distance > 9)
  // Open path without door/wall should be louder.
  const open = createSenses({ cellSize: 4 })
  open.setSource({ id: 'thief', position: [10, 2], noise: 1 })
  const loud = open.listSound(guard)[0].confidence
  assert.ok(loud > sound[0].confidence)
})

test('sliding door opens line of sight; closing blocks vision again', () => {
  const s = scene()
  assert.equal(s.listSight(guard).length, 0)
  const muffled = s.listSound(guard)[0].confidence
  // Slide door up out of the doorway gap at y=2.
  s.moveObstacle('door', { min: [4, 6], max: [5, 8] })
  const sight = s.listSight(guard)
  assert.equal(sight.length, 1)
  assert.equal(sight[0].kind, 'sight')
  assert.ok(sight[0].confidence > 0)
  assert.ok(sight[0].distance > 9)
  const clearer = s.listSound(guard)[0].confidence
  assert.ok(clearer > muffled)
  // Close door: vision blocked; sound still heard through door+walls.
  s.moveObstacle('door', { min: [4, 1], max: [5, 3] })
  assert.equal(s.listSight(guard).length, 0)
  assert.equal(s.listSound(guard).length, 1)
})

test('opaque barrier blocks sight; low attenuation still transmits sound', () => {
  const s = createSenses({ cellSize: 8 })
  s.setObstacle({ id: 'glass', min: [4, -2], max: [5, 4], opacity: 1, attenuation: 0.1 })
  s.setSource({ id: 'npc', position: [8, 0], noise: 1, light: 1 })
  const observer = { id: 'o', position: [0, 0], range: 20, hearing: 20 }
  assert.equal(s.listSight(observer).length, 0)
  const snd = s.listSound(observer)
  assert.equal(snd.length, 1)
  assert.ok(snd[0].confidence > 0.5)
})

test('light and weather scale sight confidence; stable id ordering', () => {
  const s = createSenses({ cellSize: 8, light: 1, weather: 0 })
  s.setSource({ id: 'b', position: [5, 0], light: 1 })
  s.setSource({ id: 'a', position: [4, 0], light: 1 })
  const observer = { id: 'o', position: [0, 0], range: 20, fov: Math.PI * 2 }
  const bright = s.listSight(observer)
  assert.deepEqual(
    bright.map((h) => h.id),
    ['a', 'b'],
  )
  s.setWeather(0.5)
  s.setLight(0.5)
  const dim = s.listSight(observer)
  assert.equal(dim.length, 2)
  assert.ok(dim[0].confidence < bright[0].confidence)
  assert.ok(dim[1].confidence < bright[1].confidence)
  assert.equal(s.light(), 0.5)
  assert.equal(s.weather(), 0.5)
})

test('3D AABB occlusion and FOV', () => {
  const s = createSenses({ cellSize: 4 })
  s.setObstacle({
    id: 'slab',
    min: [3, -1, -1],
    max: [4, 1, 1],
    opacity: 1,
    attenuation: 0.2,
  })
  s.setSource({ id: 't', position: [8, 0, 0], noise: 1, light: 1 })
  const eye = { id: 'e', position: [0, 0, 0], direction: [1, 0, 0], range: 20, hearing: 20, fov: Math.PI / 2 }
  assert.equal(s.listSight(eye).length, 0)
  assert.equal(s.listSound(eye).length, 1)
  s.moveObstacle('slab', { min: [3, 2, -1], max: [4, 4, 1] })
  assert.equal(s.listSight(eye).length, 1)
  const behind = { ...eye, direction: [-1, 0, 0] }
  assert.equal(s.listSight(behind).length, 0)
})

test('observe and recall remembered source with TTL decay', () => {
  const s = scene()
  s.moveObstacle('door', { min: [4, 6], max: [5, 8] })
  const seen = s.observe(guard, 0)
  assert.equal(seen.sight.length, 1)
  assert.equal(seen.sound.length, 1)
  let mem = s.recall('guard', 0)
  assert.ok(mem.some((h) => h.kind === 'sight' && h.remembered && h.source === 'thief'))
  mem = s.recall('guard', 5)
  const sightMem = mem.find((h) => h.kind === 'sight')
  assert.ok(sightMem)
  assert.ok(sightMem.confidence < 1 && sightMem.confidence > 0)
  assert.equal(s.recall('guard', 10).length, 0)
})

test('snapshot JSON round-trip is atomic on bad restore', () => {
  const s = scene()
  s.observe(guard, 2)
  const snap = s.snapshot()
  assert.equal(snap.version, 1)
  assert.equal(snap.obstacles.length, 3)
  assert.ok(snap.obstacles[0].id <= snap.obstacles[1].id)
  const json = JSON.stringify(snap)
  const again = JSON.parse(json)
  const s2 = createSenses({ cellSize: 1, light: 0, weather: 1, ttl: 1 })
  s2.restore(again)
  assert.deepEqual(s2.snapshot(), JSON.parse(json))
  assert.deepEqual(s2.listSound(guard).map((h) => h.id), s.listSound(guard).map((h) => h.id))

  const pristine = s2.snapshot()
  const pristineJson = JSON.stringify(pristine)
  assert.throws(() => s2.restore({ ...pristine, version: 2 }), RangeError)
  assert.deepEqual(s2.snapshot(), JSON.parse(pristineJson))
  assert.throws(
    () =>
      s2.restore({
        ...pristine,
        obstacles: [{ id: 'bad', min: [1, 0], max: [0, 1], opacity: 1, attenuation: 0 }],
      }),
    RangeError,
  )
  assert.deepEqual(s2.snapshot(), JSON.parse(pristineJson))
  assert.throws(
    () =>
      s2.restore({
        ...pristine,
        memory: [{ ...pristine.memory[0], kind: 'smell' }],
      }),
    TypeError,
  )
  assert.deepEqual(s2.snapshot(), JSON.parse(pristineJson))
})

test('list results sorted; remove clears geometry', () => {
  const s = createSenses()
  s.setSource({ id: 'z', position: [2, 0], noise: 1, light: 1 })
  s.setSource({ id: 'm', position: [1, 0], noise: 1, light: 1 })
  const hits = s.listSight({ id: 'o', position: [0, 0], range: 10 })
  assert.deepEqual(
    hits.map((h) => h.id),
    ['m', 'z'],
  )
  s.removeSource('m')
  assert.deepEqual(
    s.listSight({ id: 'o', position: [0, 0], range: 10 }).map((h) => h.id),
    ['z'],
  )
  s.setObstacle({ id: 'b', min: [0.4, -1], max: [0.6, 1], opacity: 1, attenuation: 1 })
  assert.equal(s.listSight({ id: 'o', position: [0, 0], range: 10 }).length, 0)
  assert.equal(s.listSound({ id: 'o', position: [0, 0], hearing: 10 }).length, 0)
  s.removeObstacle('b')
  assert.equal(s.listSight({ id: 'o', position: [0, 0], range: 10 }).length, 1)
})
