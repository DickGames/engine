// Deterministic platformer sim — fixed 60 Hz, contacts sweep/move. No DOM.

import {createContacts} from '../../web/2d/contacts.mjs'

export const WIDTH = 320
export const HEIGHT = 180
export const HZ = 60
export const STEP_MS = 1000 / 60

const SCALE = 64
const PLAYER_W = 7
const PLAYER_H = 11
const GRAVITY = 14
const JUMP_VY = -6 * SCALE
const MAX_VY = 11 * SCALE
const MOVE_VX = 2 * SCALE
const SKIN = 1 / 64

const LAYER_SOLID = 1
const LAYER_ONEWAY = 2
const LAYER_HAZARD = 4
const LAYER_GOAL = 8
const LAYER_PLAYER = 16
const MASK_PLAYER = LAYER_SOLID | LAYER_ONEWAY
/** Static level: solids, one-way thin platforms, hazard sensors, goal sensor. */
export const LEVEL_BODIES = [
  {id: 'floor1', x: 0, y: 172, w: 108, h: 8, layers: LAYER_SOLID},
  {id: 'floor2', x: 200, y: 172, w: 120, h: 8, layers: LAYER_SOLID},
  {id: 'pit', x: 108, y: 176, w: 92, h: 4, layers: LAYER_HAZARD, mask: LAYER_PLAYER, sensor: true},
  {id: 'thin1', x: 56, y: 118, w: 56, h: 2, layers: LAYER_ONEWAY, oneWay: true},
  {id: 'thin2', x: 120, y: 100, w: 48, h: 2, layers: LAYER_ONEWAY, oneWay: true},
  {id: 'thin3', x: 176, y: 128, w: 44, h: 2, layers: LAYER_ONEWAY, oneWay: true},
  {id: 'block', x: 236, y: 150, w: 36, h: 8, layers: LAYER_SOLID},
  {id: 'ledge', x: 0, y: 148, w: 40, h: 6, layers: LAYER_SOLID},
  {id: 'spike1', x: 120, y: 168, w: 6, h: 8, layers: LAYER_HAZARD, mask: LAYER_PLAYER, sensor: true},
  {id: 'spike2', x: 148, y: 168, w: 6, h: 8, layers: LAYER_HAZARD, mask: LAYER_PLAYER, sensor: true},
  {id: 'spike3', x: 176, y: 168, w: 6, h: 8, layers: LAYER_HAZARD, mask: LAYER_PLAYER, sensor: true},
  {id: 'goal', x: 292, y: 148, w: 18, h: 24, layers: LAYER_GOAL, mask: LAYER_PLAYER, sensor: true},
]

export const START = {x: 12, y: 137}

function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n
}

function px(v) {
  return (v / SCALE) | 0
}

/** FNV-1a over little-endian int32 words. */
export function hashWords(words) {
  let h = 2166136261
  for (const w of words) {
    let x = w | 0
    for (let i = 0; i < 4; i++) {
      h = Math.imul(h ^ (x & 255), 16777619)
      x >>= 8
    }
  }
  return h >>> 0
}

function installLevel(world) {
  world.clear()
  for (const b of LEVEL_BODIES) {
    world.set({
      id: b.id,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      layers: b.layers,
      mask: b.mask ?? 0xffffffff,
      sensor: !!b.sensor,
      oneWay: !!b.oneWay,
    })
  }
}

function hazardHits(world, box) {
  const movers = {
    id: '__probe__',
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    layers: LAYER_PLAYER,
    mask: LAYER_HAZARD,
  }
  world.set(movers)
  const hits = world.overlaps('__probe__')
  world.delete('__probe__')
  for (const h of hits) {
    const b = world.get(h.b === '__probe__' ? h.a : h.b)
    if (b && (b.layers & LAYER_HAZARD)) return true
  }
  return false
}

function goalHit(world, box) {
  const movers = {
    id: '__probe__',
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    layers: LAYER_PLAYER,
    mask: LAYER_GOAL,
  }
  world.set(movers)
  const hits = world.overlaps('__probe__')
  world.delete('__probe__')
  for (const h of hits) {
    const other = h.a === '__probe__' ? h.b : h.a
    const b = world.get(other)
    if (b && (b.layers & LAYER_GOAL)) return true
  }
  return false
}

export function createModel({seed = 1} = {}) {
  const world = createContacts({cellSize: 32})
  let tick = 0
  let won = false
  let lost = false
  let x = START.x * SCALE
  let y = START.y * SCALE
  let vx = 0
  let vy = 0
  let grounded = false
  let lastHits = 0
  let rng = seed >>> 0 || 1

  installLevel(world)

  function playerBox() {
    return {x: x / SCALE, y: y / SCALE, w: PLAYER_W, h: PLAYER_H}
  }

  function snapshot() {
    return {
      tick,
      won,
      lost,
      seed: rng,
      player: {
        x: px(x),
        y: px(y),
        vx: px(vx),
        vy: px(vy),
        w: PLAYER_W,
        h: PLAYER_H,
        grounded,
      },
      contacts: lastHits,
    }
  }

  function integrate(input) {
    if (won || lost) return

    const left = !!input?.left
    const right = !!input?.right
    if (left === right) vx = 0
    else vx = left ? -MOVE_VX : MOVE_VX

    if (input?.jump && grounded) vy = JUMP_VY

    vy = clamp(vy + GRAVITY, -MAX_VY, MAX_VY)

    const box = {
      x: x / SCALE,
      y: y / SCALE,
      w: PLAYER_W,
      h: PLAYER_H,
      layers: LAYER_PLAYER,
      mask: MASK_PLAYER,
    }
    const dx = vx / SCALE
    const dy = vy / SCALE
    const moved = world.move(box, dx, dy, {
      response: 'slide',
      iterations: 4,
      skin: SKIN,
    })

    x = moved.x * SCALE
    y = moved.y * SCALE
    grounded = moved.grounded
    lastHits = moved.hits.length

    if (grounded && vy > 0) vy = 0
    if (moved.hits.some(h => h.nx !== 0)) vx = 0

    const pose = {x: moved.x, y: moved.y, w: PLAYER_W, h: PLAYER_H}
    if (hazardHits(world, pose) || moved.y + PLAYER_H > HEIGHT + 4) lost = true
  }

  function step(input = {}) {
    if (won || lost) return
    integrate(input)
    if (!won && !lost && goalHit(world, playerBox())) won = true
    tick++
  }

  return {
    step,
    restart(next = {}) {
      tick = 0
      won = false
      lost = false
      x = START.x * SCALE
      y = START.y * SCALE
      vx = 0
      vy = 0
      grounded = false
      lastHits = 0
      rng = (next.seed ?? seed) >>> 0 || 1
      installLevel(world)
    },
    state() {
      return snapshot()
    },
    hash() {
      const s = snapshot()
      return hashWords([
        s.tick,
        s.won ? 1 : 0,
        s.lost ? 1 : 0,
        s.player.x,
        s.player.y,
        s.player.vx,
        s.player.vy,
        s.player.grounded ? 1 : 0,
        s.contacts,
      ])
    },
    /** Expose last sweep hits for contact-hash tests. */
    contactSignature() {
      const s = snapshot()
      return hashWords([
        s.player.x,
        s.player.y,
        s.player.grounded ? 1 : 0,
        s.contacts,
        s.won ? 1 : 0,
        s.lost ? 1 : 0,
      ])
    },
  }
}

/**
 * Replay per-frame inputs. Each entry: {left?, right?, jump?}.
 * jump is edge-style: only applied when jump:true that frame.
 */
export function replay(frames, options = {}) {
  const model = createModel(options)
  const n = options.ticks ?? frames.length
  for (let t = 0; t < n; t++) {
    const f = frames[t] ?? {}
    model.step(f)
    if (model.state().won || model.state().lost) break
  }
  return model
}

/** Scripted route: reach goal without dying (headless acceptance path). */
export function buildVictoryScript() {
  // ledge/floor → thin1 → thin2 (pit) → thin3 → floor2 → goal
  const jumpAt = new Set([14, 46, 80, 112])
  const frames = []
  for (let t = 0; t < 400; t++) {
    frames.push({
      left: false,
      right: t < 360,
      jump: jumpAt.has(t),
    })
  }
  return frames
}