// Deterministic side-scroll flight sim. Integer fixed 60 Hz. No DOM.

export const WIDTH = 320
export const HEIGHT = 180
export const HZ = 60
export const STEP_MS = 1000 / 60
export const THEMES = Object.freeze(['sunset', 'night'])

const PLANE_W = 16
const PLANE_H = 10
const PLANE_X = 40
const OB_W = 18
const OB_POOL = 8
const SPAWN_GAP = 78
const SCROLL = 2
/** Subpixels per pixel — gravity/flap stay integer while y reports in pixels. */
const SCALE = 256
/** ~10/256 px/frame² → idle crash after first flap in ~63 frames (>1s). */
const GRAVITY = 10
/** Sets vy; with GRAVITY, ~2 flaps/s (every 30 frames) nets near-zero lift. */
const FLAP_VY = -155
const VY_MAX = 8 * SCALE
const GAP_MIN = 44
const GAP_SPAN = 28
const CEILING = 4
const FLOOR = HEIGHT - 12
const START_Y = 80 * SCALE

function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n
}

function px(v) {
  return (v / SCALE) | 0
}

function overlaps(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by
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

function themeIndex(theme) {
  const i = THEMES.indexOf(theme)
  return i < 0 ? 0 : i
}

export function createModel({seed = 1, theme = 'sunset'} = {}) {
  let tick = 0
  let score = 0
  let lost = false
  let started = false
  let y = START_Y
  let vy = 0
  let rng = seed >>> 0 || 1
  let themeId = themeIndex(theme)
  let spawnIn = 30
  const pool = Array.from({length: OB_POOL}, () => ({
    alive: false,
    x: 0,
    gapY: 0,
    gapH: 0,
    scored: false,
  }))

  function rand() {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    return rng
  }

  function acquire() {
    for (const o of pool) if (!o.alive) return o
    return null
  }

  function spawn() {
    const o = acquire()
    if (!o) return
    const gapH = GAP_MIN + (rand() % GAP_SPAN)
    const lo = CEILING + 8
    const hi = FLOOR - gapH - 8
    o.alive = true
    o.x = WIDTH + 8
    o.gapY = lo + (rand() % Math.max(1, hi - lo + 1))
    o.gapH = gapH
    o.scored = false
  }

  function planeY() {
    return px(y)
  }

  function hitObstacle(o) {
    const py = planeY()
    const topH = o.gapY
    const botY = o.gapY + o.gapH
    const botH = HEIGHT - botY
    return (
      (topH > 0 && overlaps(PLANE_X, py, PLANE_W, PLANE_H, o.x, 0, OB_W, topH)) ||
      (botH > 0 && overlaps(PLANE_X, py, PLANE_W, PLANE_H, o.x, botY, OB_W, botH))
    )
  }

  function collide() {
    const py = planeY()
    if (py < CEILING || py + PLANE_H > FLOOR) return true
    for (const o of pool) if (o.alive && hitObstacle(o)) return true
    return false
  }

  function snapshot() {
    const obstacles = pool
      .filter(o => o.alive)
      .map(o => ({x: o.x, gapY: o.gapY, gapH: o.gapH, scored: o.scored}))
      .sort((a, b) => a.x - b.x || a.gapY - b.gapY)
    return {
      tick,
      score,
      lost,
      theme: THEMES[themeId],
      seed: rng,
      plane: {x: PLANE_X, y: planeY(), vy: px(vy), w: PLANE_W, h: PLANE_H},
      obstacles,
      spawnIn,
    }
  }

  return {
    flap() {
      if (lost) return
      started = true
      vy = FLAP_VY
    },
    step() {
      if (lost || !started) return
      vy = clamp(vy + GRAVITY, -VY_MAX, VY_MAX)
      y += vy
      spawnIn--
      if (spawnIn <= 0) {
        spawn()
        spawnIn = SPAWN_GAP
      }
      for (const o of pool) {
        if (!o.alive) continue
        o.x -= SCROLL
        if (!o.scored && o.x + OB_W < PLANE_X) {
          o.scored = true
          score++
        }
        if (o.x + OB_W < -4) o.alive = false
      }
      if (collide()) lost = true
      tick++
    },
    restart(next = {}) {
      tick = 0
      score = 0
      lost = false
      started = false
      y = START_Y
      vy = 0
      rng = (next.seed ?? seed) >>> 0 || 1
      themeId = themeIndex(next.theme ?? THEMES[themeId])
      spawnIn = 30
      for (const o of pool) o.alive = false
    },
    setTheme(name) {
      themeId = themeIndex(name)
    },
    state() {
      return snapshot()
    },
    hash() {
      const s = snapshot()
      const words = [
        s.tick,
        s.score,
        s.lost ? 1 : 0,
        themeId,
        s.seed,
        s.plane.y,
        s.plane.vy,
        s.spawnIn,
        s.obstacles.length,
      ]
      for (const o of s.obstacles) {
        words.push(o.x, o.gapY, o.gapH, o.scored ? 1 : 0)
      }
      return hashWords(words)
    },
  }
}

/** Apply flaps at given ticks, then step through `ticks` frames. */
export function replay(flapTicks, options = {}) {
  const model = createModel(options)
  const flaps = new Set(flapTicks)
  const end = options.ticks ?? Math.max(0, ...flapTicks, 0) + 1
  for (let t = 0; t < end; t++) {
    if (flaps.has(t)) model.flap()
    model.step()
  }
  return model
}
