// Harbor convoy: two-seat thrust mission. Pure ES, no imports.
// State: [version, tick, position, velocity, npc, energy, hp, district, done]
// Usage: step(INITIAL, 1, 1); valid(state); const c = createConvoy(); c.snapshot()

export const INITIAL = Object.freeze([1, 0, 0, 0, 0, 12, 6, 0, 0])

function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n
}

function intIn(n, lo, hi) {
  return typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi
}

function npcOf(position) {
  return position < 8 ? 1 : position < 14 ? -1 : 0
}

function districtOf(position) {
  return position >= 10 ? 1 : 0
}

function doneOf(tick, position, hp) {
  return hp <= 0 || tick >= 50 ? 2 : position === 20 ? 1 : 0
}

function copyState(state) {
  return [
    state[0],
    state[1],
    state[2],
    state[3],
    state[4],
    state[5],
    state[6],
    state[7],
    state[8],
  ]
}

/** Ranges + derived district/done invariants. npc is last applied wind (-1..1). */
export function valid(state) {
  if (!Array.isArray(state) || state.length !== 9) return false
  for (let i = 0; i < 9; i++) {
    if (typeof state[i] !== 'number' || !Number.isInteger(state[i])) return false
  }
  const version = state[0]
  const tick = state[1]
  const position = state[2]
  const velocity = state[3]
  const npc = state[4]
  const energy = state[5]
  const hp = state[6]
  const district = state[7]
  const done = state[8]
  if (version !== 1) return false
  if (tick < 0 || tick > 50 || hp < 0 || hp > 6 || hp % 2 !== 0) return false
  if (position < 0 || position > 20) return false
  if (velocity < -3 || velocity > 3) return false
  if (npc < -1 || npc > 1) return false
  if (energy < 0 || energy > 12) return false
  if (district !== districtOf(position)) return false
  if (done !== 0 && done !== 1 && done !== 2) return false
  if (done !== doneOf(tick, position, hp)) return false
  return true
}

function requireState(state, label) {
  if (!Array.isArray(state) || state.length !== 9) {
    throw new TypeError(label + ' must be a length-9 integer array')
  }
  if (!valid(state)) throw new RangeError(label + ' failed convoy invariants')
  return copyState(state)
}

function thrust(n, label) {
  if (!intIn(n, -1, 1)) throw new RangeError(label + ' thrust must be integer -1..1')
  return n === 0 ? 0 : n
}

/**
 * Advance one tick. Does not mutate `state`.
 * @param {readonly number[]} state
 * @param {number} p0
 * @param {number} p1
 */
export function step(state, p0, p1) {
  const cur = requireState(state, 'state')
  const a = thrust(p0, 'p0')
  const b = thrust(p1, 'p1')
  if (cur[8] !== 0) throw new RangeError('convoy already done')

  let tick = cur[1] + 1
  const oldPos = cur[2]
  let velocity = cur[3]
  let energy = cur[5]
  let hp = cur[6]

  const npc = npcOf(oldPos)
  const push = energy > 0 ? a + b : 0
  energy = clamp(energy - (push === 0 ? -1 : 1), 0, 12)
  velocity = clamp(velocity + push + npc, -3, 3)

  if (oldPos < 10 && oldPos + velocity >= 10 && velocity === 3) {
    hp -= 2
    velocity = 1
  }

  const position = clamp(oldPos + velocity, 0, 20)
  const district = districtOf(position)
  const done = doneOf(tick, position, hp)

  return [1, tick, position, velocity, npc, energy, hp, district, done]
}

/** JSON-safe copy with stable field order. */
export function snapshot(state) {
  const s = requireState(state, 'state')
  return {
    version: 1,
    state: s,
  }
}

/** Validate fully, then return a new state array (atomic). */
export function restore(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('Expected snapshot object')
  }
  if (raw.version !== 1) throw new RangeError('Unsupported snapshot version')
  if (!Array.isArray(raw.state)) throw new TypeError('snapshot.state must be an array')
  // Copy before validate so caller mutation during checks cannot affect result.
  if (!Array.isArray(raw.state) || raw.state.length !== 9) throw new TypeError("snapshot.state must be length 9")
  const next = copyState(raw.state)
  if (next.length !== 9) throw new TypeError('snapshot.state must be length 9')
  if (!valid(next)) throw new RangeError('snapshot.state failed convoy invariants')
  return next
}

/**
 * Run inputs from `start`, recording each resulting state (not the seed).
 * @param {readonly (readonly [number, number])[]} inputs
 * @param {readonly number[]} [start]
 */
export function trace(inputs, start = INITIAL) {
  if (!Array.isArray(inputs)) throw new TypeError('inputs must be an array')
  let state = requireState(start, 'start')
  const out = []
  for (let i = 0; i < inputs.length; i++) {
    const pair = inputs[i]
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new TypeError('inputs[' + i + '] must be [p0, p1]')
    }
    state = step(state, pair[0], pair[1])
    out.push(copyState(state))
  }
  return out
}

/**
 * First differing frame between two result traces, or null if equal.
 * @param {readonly (readonly number[])[]} expected
 * @param {readonly (readonly number[])[]} actual
 */
export function firstDivergence(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual)) {
    throw new TypeError('Expected arrays')
  }
  const n = Math.max(expected.length, actual.length)
  for (let i = 0; i < n; i++) {
    const e = expected[i]
    const a = actual[i]
    if (e == null || a == null) {
      return {
        index: i,
        expected: e == null ? undefined : copyState(e),
        actual: a == null ? undefined : copyState(a),
      }
    }
    if (!Array.isArray(e) || !Array.isArray(a) || e.length !== 9 || a.length !== 9) {
      return {index: i, expected: e, actual: a}
    }
    let same = true
    for (let k = 0; k < 9; k++) {
      if (e[k] !== a[k]) {
        same = false
        break
      }
    }
    if (!same) {
      return {index: i, expected: copyState(e), actual: copyState(a)}
    }
  }
  return null
}

/** Mutable holder: snapshot / atomic restore without caller mutation. */
export function createConvoy(initial = INITIAL) {
  let state = requireState(initial, 'initial')

  return {
    state() {
      return copyState(state)
    },
    step(p0, p1) {
      state = step(state, p0, p1)
      return copyState(state)
    },
    snapshot() {
      return snapshot(state)
    },
    restore(raw) {
      const next = restore(raw)
      state = next
      return copyState(state)
    },
  }
}

export default createConvoy
