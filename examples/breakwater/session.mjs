// Pure Breakwater play session: select → forecast → confirm. No UI.

import {forecast, initial, journal, reachable} from './rules.mjs'

function cloneState(s) {
  return {
    turn: s.turn,
    boat: s.boat,
    people: s.people.slice(),
    crates: s.crates.slice(),
    status: s.status,
  }
}

function validateReplay(actions) {
  if (!Array.isArray(actions)) throw new TypeError('actions must be an array')
  let state = initial()
  const confirmed = []
  for (let i = 0; i < actions.length; i++) {
    const to = actions[i]
    if (!Number.isInteger(to) || to < 0 || to > 63) {
      throw new Error(`illegal action at ${i}`)
    }
    if (state.status !== 'playing') throw new Error(`illegal action at ${i}`)
    const fc = forecast(state, to)
    if (!fc) throw new Error(`illegal action at ${i}`)
    state = fc.next
    confirmed.push(to)
  }
  const ended = journal(actions)
  if (
    ended.turn !== state.turn ||
    ended.boat !== state.boat ||
    ended.status !== state.status
  ) {
    throw new Error('journal mismatch')
  }
  return {state: cloneState(ended), confirmed}
}

export function createSession(actions = []) {
  let {state, confirmed} = validateReplay(actions.slice())
  let selected = false
  let preview = null
  let pendingTo = -1

  function clearIntent() {
    selected = false
    preview = null
    pendingTo = -1
  }

  return {
    get state() {
      return cloneState(state)
    },
    get selected() {
      return selected
    },
    get targets() {
      if (!selected || state.status !== 'playing') return []
      return reachable(state).slice()
    },
    get preview() {
      return preview
    },
    get actions() {
      return confirmed.slice()
    },

    pick(index) {
      if (state.status !== 'playing') return
      if (!selected) {
        if (index === state.boat) {
          selected = true
          preview = null
          pendingTo = -1
        }
        return
      }
      if (index === state.boat) {
        preview = null
        pendingTo = -1
        return
      }
      const fc = forecast(state, index)
      if (!fc) return
      preview = fc
      pendingTo = index
    },

    cancel() {
      clearIntent()
    },

    confirm(expectedTurn) {
      if (!preview || pendingTo < 0) return false
      if (expectedTurn !== state.turn) return false
      state = cloneState(preview.next)
      confirmed.push(pendingTo)
      clearIntent()
      return true
    },

    restart() {
      state = cloneState(initial())
      confirmed = []
      clearIntent()
    },
  }
}
