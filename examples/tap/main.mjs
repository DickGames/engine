import {createCommands} from '../../web/2d/commands.mjs'
import {createCanvas} from '../../web/2d/canvas.mjs'
import {createTap} from '../../web/2d/tap.mjs'
import {createShipAtlas, SHIP, NAVY} from './art.mjs'

const CENTERS = [80, 240]
const MID_Y = 90
const HALF = SHIP / 2

function hits(x, y, side) {
  const cx = CENTERS[side]
  return x >= cx - HALF && x < cx + HALF && y >= MID_Y - HALF && y < MID_Y + HALF
}

function start(canvas = globalThis.document?.getElementById('game')) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected #game canvas')
  canvas.style.background = NAVY
  const atlas = createShipAtlas()
  const commands = createCommands(1)
  const renderer = createCanvas(canvas, atlas)
  let side = 0
  let frames = 0
  let disposed = false

  function paint() {
    if (disposed) return
    const x = CENTERS[side] - HALF
    const y = MID_Y - HALF
    commands.reset()
    commands.sprite(x, y, SHIP, SHIP)
    renderer.draw(commands)
    frames++
  }

  const pointer = createTap(canvas, (x, y) => {
    if (disposed || !hits(x, y, side)) return
    side ^= 1
    paint()
  })

  paint()

  return {
    restart() {
      if (disposed) return
      side = 0
      frames = 0
      paint()
    },
    dispose() {
      if (disposed) return
      disposed = true
      pointer.dispose()
      renderer.dispose()
    },
    state() {
      return {side, frames}
    },
  }
}

const game = start()
globalThis.game = game
export {start}
