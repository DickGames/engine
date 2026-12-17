import {createCommands} from '../../web/2d/commands.mjs'
import {createCanvas} from '../../web/2d/canvas.mjs'
import {createTap} from '../../web/2d/tap.mjs'
import {createShipAtlas, SHIP, NAVY} from './art.mjs'

type Side = 0 | 1

export type GameState = {side: Side; frames: number}

export type Game = {
  restart(): void
  dispose(): void
  state(): GameState
}

const CENTERS: readonly [number, number] = [80, 240]
const MID_Y = 90
const HALF = SHIP / 2

function hits(x: number, y: number, side: Side): boolean {
  const cx = CENTERS[side]
  return x >= cx - HALF && x < cx + HALF && y >= MID_Y - HALF && y < MID_Y + HALF
}

export function start(
  canvas: HTMLCanvasElement | null = globalThis.document?.getElementById(
    'game',
  ) as HTMLCanvasElement | null,
): Game {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected #game canvas')
  canvas.style.background = NAVY
  const atlas = createShipAtlas()
  const commands = createCommands(1)
  const renderer = createCanvas(canvas, atlas)
  let side: Side = 0
  let frames = 0
  let disposed = false

  function paint(): void {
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
    side = (side ^ 1) as Side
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
;(globalThis as typeof globalThis & {game: Game}).game = game
