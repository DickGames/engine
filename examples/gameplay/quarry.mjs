// Destructible streamed 2D platformer sim — 16px tiles, Tiled JSON, no DOM.
import {importTiled} from '../../web/2d/tilemap.mjs'
import {createContacts, overlapShapes, aabb} from '../../web/2d/contacts.mjs'
import {submergedBoxForces} from '../../web/gameplay/forces.mjs'
import {createRig} from '../../web/2d/rig.mjs'
import {createAnimationGraph} from '../../web/2d/animation-graph.mjs'

export const TILE = 16
export const CHUNK_W = 12
export const CHUNK_H = 8

const LAYER_SOLID = 1
const LAYER_PLAYER = 2
const BODY_W = 10
const BODY_H = 14
const FEET_R = 4
const GRAV = 0.42
const MOVE = 2.4
const JUMP = -8.5
const MAX_VY = 12
const DT_MS = 1000 / 60

const TILESET = {
  firstgid: 1,
  name: 'quarry',
  tilewidth: TILE,
  tileheight: TILE,
  tilecount: 4,
  columns: 4,
  image: 'quarry.png',
  imagewidth: 64,
  imageheight: 16,
  tiles: [
    {id: 0, properties: [{name: 'solid', type: 'bool', value: true}, {name: 'kind', type: 'string', value: 'stone'}]},
    {
      id: 1,
      properties: [
        {name: 'solid', type: 'bool', value: true},
        {name: 'breakable', type: 'bool', value: true},
        {name: 'kind', type: 'string', value: 'dirt'},
      ],
    },
    {id: 2, properties: [{name: 'kind', type: 'string', value: 'water'}]},
    {
      id: 3,
      properties: [
        {name: 'solid', type: 'bool', value: true},
        {name: 'breakable', type: 'bool', value: true},
        {name: 'kind', type: 'string', value: 'ore'},
      ],
    },
  ],
}

function tiledMap(width, height, data, objects = []) {
  const layers = [{type: 'tilelayer', name: 'terrain', width, height, data}]
  if (objects.length) layers.push({type: 'objectgroup', name: 'markers', objects})
  return {
    type: 'map',
    orientation: 'orthogonal',
    width,
    height,
    tilewidth: TILE,
    tileheight: TILE,
    tilesets: [TILESET],
    layers,
  }
}

function floorRow(w, yRow, fill = 1) {

  const data = new Array(w * CHUNK_H).fill(0)
  for (let c = 0; c < w; c++) data[yRow * w + c] = fill
  return data
}

/** Chunk 0: spawn, breakable wall before stream boundary. */
function chunk0Doc() {
  const w = CHUNK_W
  const h = CHUNK_H
  const data = floorRow(w, h - 1)
  data[(h - 2) * w + 8] = 2
  data[(h - 2) * w + 9] = 2
  data[(h - 3) * w + 8] = 2
  return tiledMap(w, h, data, [
    {id: 1, name: 'spawn', x: TILE * 1.5, y: TILE * (h - 2) - 4, width: 8, height: 8},
  ])
}

/** Chunk 1: wade pool (water forces). */
function chunk1Doc() {
  const w = CHUNK_W
  const h = CHUNK_H
  const data = floorRow(w, h - 1)
  for (let r = h - 3; r < h - 1; r++) {
    for (let c = 4; c <= 6; c++) data[r * w + c] = 3
  }
  data[(h - 2) * w + 9] = 2
  return tiledMap(w, h, data)
}

/** Chunk 2: exit flag. */
function chunk2Doc() {
  const w = CHUNK_W
  const h = CHUNK_H
  const data = floorRow(w, h - 1)
  return tiledMap(w, h, data, [
    {
      id: 2,
      name: 'goal',
      type: 'goal',
      x: TILE * (w - 2),
      y: TILE * (h - 2) - 8,
      width: TILE,
      height: TILE * 2,
    },
  ])
}

const CHUNK_DOCS = [chunk0Doc, chunk1Doc, chunk2Doc]

function importChunk(doc) {
  const r = importTiled(doc, {throwOnError: true})
  if (!r.ok || !r.map) throw new Error('Tiled import failed')
  if (r.map.tileWidth !== TILE || r.map.tileHeight !== TILE) throw new Error('Expected 16px tiles')
  return r.map
}

function gidKind(map, gid) {
  if (!gid) return null
  const t = map.tile(gid)
  if (!t) return 'unknown'
  if (t.properties?.kind) return t.properties.kind
  if (t.properties?.breakable) return 'dirt'
  return t.solid ? 'stone' : 'air'
}

function breakable(map, col, row) {
  const gid = map.getAt('terrain', col, row)
  const t = map.tile(gid)
  return !!(t?.properties?.breakable)
}

export function createQuarry() {
  const world = createContacts({cellSize: TILE * 2})
  const broken = new Set()
  const chunks = new Map()
  let goals = []
  let spawn = {x: TILE * 2, y: TILE * (CHUNK_H - 2) - BODY_H}
  let x = spawn.x
  let y = spawn.y
  let vx = 0
  let vy = 0
  let grounded = false
  let facing = 1
  let won = false
  let tick = 0
  let swingT = 0

  const rig = createRig([
    {id: 'torso', parent: null, x: 0, y: 0, angle: 0, length: 0},
    {id: 'arm', parent: 'torso', x: 4, y: 5, angle: -0.2, length: 7},
    {id: 'fore', parent: 'arm', x: 7, y: 0, angle: 0.3, length: 6},
  ])

  const anim = createAnimationGraph(
    {
      idle: {duration: 400, loop: true, keys: [{time: 0, values: {bob: 0}}, {time: 400, values: {bob: 1}}]},
      run: {duration: 280, loop: true, keys: [{time: 0, values: {bob: 0}}, {time: 140, values: {bob: 2}}]},
      jump: {duration: 320, loop: false, keys: [{time: 0, values: {bob: 0}}, {time: 160, values: {bob: 3}}]},
      swing: {duration: 200, loop: false, keys: [{time: 0, values: {bob: 0}}, {time: 100, values: {bob: 4}}]},
    },
    'idle',
  )

  function chunkIndexForPx(px) {
    return Math.max(0, Math.min(CHUNK_DOCS.length - 1, Math.floor(px / (CHUNK_W * TILE))))
  }

  function ensureChunks() {
    const ci = chunkIndexForPx(x + BODY_W * 0.5)
    for (let i = Math.max(0, ci - 1); i <= Math.min(CHUNK_DOCS.length - 1, ci + 1); i++) {
      if (chunks.has(i)) continue
      const map = importChunk(CHUNK_DOCS[i]())
      chunks.set(i, map)
      if (i === 0) {
        for (const obj of map.objects) {
          if (obj.name === 'spawn') {
            spawn = {x: obj.x, y: obj.y - BODY_H + 4}
            if (tick === 0) {
              x = spawn.x
              y = spawn.y
            }
          }
        }
      }
    }
    fixGoals()
  }

  function fixGoals() {
    goals = []
    for (const [i, map] of chunks) {
      const ox = i * CHUNK_W * TILE
      for (const obj of map.objects) {
        if (obj.type === 'goal' || obj.name === 'goal') {
          goals.push({x: ox + obj.x, y: obj.y, w: obj.width, h: obj.height})
        }
      }
    }
  }

  function worldCell(wx, wy) {
    for (const [i, map] of chunks) {
      const lc = wx - i * CHUNK_W
      if (lc < 0 || lc >= map.width || wy < 0 || wy >= map.height) continue
      if (broken.has(`${wx},${wy}`)) return {map, col: lc, row: wy, wx, wy, gid: 0, empty: true}
      const gid = map.getAt('terrain', lc, wy)
      return {map, col: lc, row: wy, wx, wy, gid, empty: !gid}
    }
    return null
  }

  function isSolidWx(wx, wy) {
    if (broken.has(`${wx},${wy}`)) return false
    const c = worldCell(wx, wy)
    if (!c || !c.map) return true
    return c.map.isSolid(c.col, c.row)
  }

  function syncTiles() {
    world.clear()
    for (const [i, map] of chunks) {
      const base = i * CHUNK_W
      for (let row = 0; row < map.height; row++) {
        for (let col = 0; col < map.width; col++) {
          const wx = base + col
          const wy = row
          if (broken.has(`${wx},${wy}`)) continue
          if (!map.isSolid(col, row)) continue
          world.set({
            id: `t:${wx},${wy}`,
            x: wx * TILE,
            y: wy * TILE,
            w: TILE,
            h: TILE,
            layers: LAYER_SOLID,
          })
        }
      }
    }
  }

  function feetPose() {
    return {kind: 'circle', x: x + BODY_W * 0.5, y: y + BODY_H - FEET_R, r: FEET_R}
  }

  function bodyPose() {
    return {x, y, w: BODY_W, h: BODY_H}
  }

  function resolveFeet() {
    const feet = feetPose()
    let changed = false
    for (let pass = 0; pass < 4; pass++) {
      let hit = false
      for (const [i, map] of chunks) {
        const base = i * CHUNK_W
        for (let row = 0; row < map.height; row++) {
          for (let col = 0; col < map.width; col++) {
            const wx = base + col
            const wy = row
            if (!isSolidWx(wx, wy)) continue
            const box = aabb(wx * TILE, wy * TILE, TILE, TILE)
            if (!overlapShapes(feet, box)) continue
            const cx = Math.min(Math.max(feet.x, box.x), box.x + box.w)
            const cy = Math.min(Math.max(feet.y, box.y), box.y + box.h)
            const dx = feet.x - cx
            const dy = feet.y - cy
            const d = Math.hypot(dx, dy) || 1
            const push = FEET_R - d + 0.01
            if (push > 0) {
              feet.x += (dx / d) * push
              feet.y += (dy / d) * push
              y += (dy / d) * push
              hit = true
              changed = true
            }
          }
        }
      }
      if (!hit) break
    }
    return changed
  }

  function waterForces() {
    const fx = feetPose().x
    const fy = feetPose().y
    const wx = Math.floor(fx / TILE)
    const wy = Math.floor(fy / TILE)
    const cell = worldCell(wx, wy)
    if (!cell || cell.empty) return
    const kind = gidKind(cell.map, cell.gid)
    if (kind !== 'water') return
    const surfaceY = wy * TILE
    const halfW = BODY_W * 0.5
    const halfH = BODY_H * 0.5
    const cx = x + halfW
    const cy = y + halfH
    const f = submergedBoxForces(
      {surfaceY, density: 0.9, gravity: GRAV, linearDrag: 0.35},
      {cx, cy, halfW, halfH, vx, vy},
    )
    vx += f.fx / (BODY_W * BODY_H)
    vy += f.fy / (BODY_W * BODY_H)
  }

  function handWorld() {
    const ox = x + BODY_W * 0.5
    const oy = y + 7
    rig.set('torso', {x: ox, y: oy, angle: facing < 0 ? Math.PI : 0})
    const bob = anim.sample().bob || 0
    const tx = ox + facing * (10 + bob * 0.15)
    const ty = oy + 4 + bob * 0.1
    rig.solve('arm', 'fore', tx, ty, facing)
    const j = rig.joint('fore')
    return {x: j.endX, y: j.endY}
  }

  function tryBreak() {
    const hx = x + (facing > 0 ? BODY_W : 0)
    const hy = y + BODY_H * 0.4
    const wx = Math.floor((hx + facing * TILE * 0.5) / TILE)
    const wy = Math.floor(hy / TILE)
    const cell = worldCell(wx, wy)
    if (!cell || cell.empty) return false
    if (!breakable(cell.map, cell.col, cell.row)) return false
    broken.add(`${wx},${wy}`)
    syncTiles()
    swingT = 12
    anim.play('swing', 40)
    return true
  }

  function checkGoal() {
    const box = bodyPose()
    for (const g of goals) {
      if (box.x < g.x + g.w && box.x + box.w > g.x && box.y < g.y + g.h && box.y + box.h > g.y) return true
    }
    return false
  }

  function collectTiles() {
    const out = []
    for (const [i, map] of chunks) {
      const base = i * CHUNK_W
      for (let row = 0; row < map.height; row++) {
        for (let col = 0; col < map.width; col++) {
          const wx = base + col
          const wy = row
          if (broken.has(`${wx},${wy}`)) continue
          const gid = map.getAt('terrain', col, row)
          if (!gid) continue
          const kind = gidKind(map, gid)
          out.push({x: wx * TILE, y: wy * TILE, kind})
        }
      }
    }
    return out
  }

  function pruneChunks() {
    const ci = chunkIndexForPx(x + BODY_W * 0.5)
    for (const key of [...chunks.keys()]) {
      if (Math.abs(key - ci) > 1) chunks.delete(key)
    }
  }

  ensureChunks()
  fixGoals()
  syncTiles()

  function snapshot() {
    return {
      tick,
      won,
      x,
      y,
      vx,
      vy,
      grounded,
      facing,
      swingT,
      broken: [...broken],
      chunkKeys: [...chunks.keys()],
      spawn,
      animState: anim.state,
    }
  }

  function restore(s) {
    if (!s || typeof s !== 'object') throw new TypeError('Expected snapshot')
    tick = s.tick
    won = !!s.won
    x = s.x
    y = s.y
    vx = s.vx
    vy = s.vy
    grounded = !!s.grounded
    facing = s.facing ?? 1
    swingT = s.swingT ?? 0
    broken.clear()
    for (const k of s.broken ?? []) broken.add(k)
    chunks.clear()
    ensureChunks()
    fixGoals()
    syncTiles()
    if (s.animState) anim.play(s.animState, 0)
  }

  function step(input = {}) {
    if (won) return
    ensureChunks()
    const left = !!input.left
    const right = !!input.right
    if (left && !right) {
      vx = -MOVE
      facing = -1
    } else if (right && !left) {
      vx = MOVE
      facing = 1
    } else if (!input.breakBlock) {
      vx = 0
    }
    if (input.jump && grounded) vy = JUMP
    if (input.breakBlock) tryBreak()

    vy = Math.min(MAX_VY, vy + GRAV)
    waterForces()

    const mover = {
      id: 'hero',
      ...bodyPose(),
      layers: LAYER_PLAYER,
      mask: LAYER_SOLID,
    }
    world.set(mover)
    const moved = world.move(mover, vx, vy, {response: 'slide', iterations: 4, skin: 0.02})
    x = Math.max(0, Math.min(CHUNK_DOCS.length*CHUNK_W*TILE-BODY_W,moved.x))
    y = moved.y
    grounded = moved.grounded
    if (grounded && vy > 0) vy = 0
    if (moved.hits.some((h) => h.nx !== 0)) vx = 0
    resolveFeet()
    world.delete('hero')

    if (grounded && Math.abs(vx) > 0.1) anim.play('run', 80)
    else if (!grounded) anim.play('jump', 60)
    else if (swingT <= 0) anim.play('idle', 120)
    anim.advance(DT_MS)
    if (swingT > 0) swingT--

    pruneChunks()
    syncTiles()
    if (!won && checkGoal()) won = true
    tick++
  }

  function state() {
    const hand = handWorld()
    return {
      hero: {x, y},
      hand: {x: hand.x, y: hand.y},
      tiles: collectTiles(),
      won,
      tick,
      facing,
      grounded,
      chunks: [...chunks.keys()].sort((a, b) => a - b),
      anim: anim.state,
      bodies: ['aabb', 'circle'],
    }
  }

  return {step, state, snapshot, restore}
}