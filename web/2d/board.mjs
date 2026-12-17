// Deterministic 8×8 board example. Fills a commands buffer from seed + actions.
// Self-contained: no imports; host supplies a createCommands-compatible buffer.
const SIZE = 8
const CELLS = SIZE * SIZE
const TILE_UV = 0.25

function nextSeed(s) {
  // Unsigned 32-bit LCG so `%` never yields a negative remainder.
  return (Math.imul(s, 1664525) + 1013904223) >>> 0
}

function requireCell(value) {
  if (!Number.isInteger(value)) throw TypeError('Expected an integer cell index')
  return value
}

export function createBoard(seed = 1) {
  let state = seed >>> 0
  if (!state) state = 1
  const tiles = new Uint8Array(CELLS)
  const pieces = new Uint8Array(CELLS)
  for (let i = 0; i < CELLS; i++) {
    state = nextSeed(state)
    tiles[i] = state & 3
    state = nextSeed(state)
    pieces[i] = state % 11 === 0 ? 1 + (state % 3) : 0
  }
  let selected = -1

  return {
    size: SIZE,
    tiles,
    pieces,
    get selected() {
      return selected
    },
    apply(action) {
      if (!action || typeof action !== 'object') throw Error('Expected an action')
      if (action.type === 'select') {
        if (!('index' in action)) throw TypeError('Expected an integer cell index')
        const index = requireCell(action.index)
        if (index < 0 || index >= CELLS) throw RangeError('Cell out of range')
        selected = selected === index ? -1 : index
        return true
      }
      if (action.type === 'move') {
        if (!('from' in action) || !('to' in action))
          throw TypeError('Expected an integer cell index')
        const from = requireCell(action.from)
        const to = requireCell(action.to)
        if (from < 0 || from >= CELLS || to < 0 || to >= CELLS) return false
        if (!pieces[from] || pieces[to]) return false
        pieces[to] = pieces[from]
        pieces[from] = 0
        selected = to
        return true
      }
      throw Error('Unknown action ' + action.type)
    },
    compose(commands, {x = 0, y = 0, cell = 32} = {}) {
      if (!commands || typeof commands.reset !== 'function' || typeof commands.sprite !== 'function')
        throw Error('Expected a commands buffer')
      commands.reset()
      for (let i = 0; i < CELLS; i++) {
        const col = i & 7
        const row = i >> 3
        const t = tiles[i]
        commands.sprite(
          x + col * cell,
          y + row * cell,
          cell,
          cell,
          (t & 3) * TILE_UV,
          0,
          TILE_UV,
          TILE_UV,
          1,
        )
      }
      for (let i = 0; i < CELLS; i++) {
        const kind = pieces[i]
        if (!kind) continue
        const col = i & 7
        const row = i >> 3
        const pad = cell * 0.2
        const size = cell - pad * 2
        commands.sprite(
          x + col * cell + pad,
          y + row * cell + pad,
          size,
          size,
          (kind - 1) * TILE_UV,
          TILE_UV,
          TILE_UV,
          TILE_UV,
          1,
        )
      }
      if (selected >= 0) {
        const col = selected & 7
        const row = selected >> 3
        commands.sprite(
          x + col * cell,
          y + row * cell,
          cell,
          cell,
          3 * TILE_UV,
          TILE_UV,
          TILE_UV,
          TILE_UV,
          0.45,
        )
      }
      return commands.count
    },
  }
}
