/**
 * Shared Breakwater winning sea trace and pure 3-step traversal.
 * Each destination yields select-boat, select-target, confirm with expected hashes.
 * No I/O and no mutation of engine state — callback owns side effects.
 */
import {forecast, hash, initial} from '../examples/breakwater/rules.mjs'

export const WIN_TRACE = Object.freeze([41, 25, 8, 0, 3, 20, 14])
export const CONFIRM = 64

/**
 * Walk destinations (default WIN_TRACE). For each cell, call `onStep` three times:
 * (boat, beforeHash), (to, beforeHash), (CONFIRM, afterHash).
 * Returns the final rules state. Throws if callback is not a function, destinations
 * are not iterable, or forecast rejects a destination.
 */
export function traverseWinTrace(onStep, destinations = WIN_TRACE) {
  if (typeof onStep !== 'function') throw new TypeError('Expected step callback')
  if (destinations == null || typeof destinations[Symbol.iterator] !== 'function') {
    throw new TypeError('Expected destinations iterable')
  }

  let state = initial()
  for (const to of destinations) {
    const before = hash(state)
    const step = forecast(state, to)
    if (!step) throw new Error('forecast rejected ' + to)
    const after = hash(step.next)
    onStep(state.boat, before)
    onStep(to, before)
    onStep(CONFIRM, after)
    state = step.next
  }
  return state
}
