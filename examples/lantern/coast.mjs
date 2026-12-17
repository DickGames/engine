import {drawHero,drawLamp,drawTerrain} from './art.mjs'
import {createWorldgen} from '../../web/2d/worldgen.mjs'
import createRegions from '../../web/2d/regions.mjs'
import {createGrid} from '../../web/2d/path.mjs'

const WORLD = 256
const CHUNK = 16
const VIEW_W = 20
const VIEW_H = 12
const TILE = 16
const SAVE_V = 1
const SEED = 0x6c616e74
const RADIUS = 1
const CORRIDOR_Y = 8
const CORRIDOR_X0 = 14
const CORRIDOR_X1 = 50
const START = {x: 14, y: 8}
const DRIFT = {x: 15, y: 8}
const BRIDGE = {x: 16, y: 8}
const BEACON = {x: 50, y: 8}

const T = {
  WATER: 0,
  SAND: 1,
  GRASS: 2,
  ROCK: 3,
  BRIDGE_BAD: 4,
  BRIDGE_OK: 5,
  DRIFT: 6,
  BEACON: 7,
}

const grid = createGrid(VIEW_W, VIEW_H)

function camera(x, y) {
  let cx = x - (VIEW_W >> 1)
  let cy = y - (VIEW_H >> 1)
  if (cx < 0) cx = 0
  if (cy < 0) cy = 0
  if (cx > WORLD - VIEW_W) cx = WORLD - VIEW_W
  if (cy > WORLD - VIEW_H) cy = WORLD - VIEW_H
  return {cx, cy}
}

function inWorld(wx, wy) {
  return wx >= 0 && wy >= 0 && wx < WORLD && wy < WORLD
}

function goalText(core) {
  if (core.won) return 'Маяк восстановлен.'
  if (!core.gathered) return 'Подберите доски у воды.'
  if (!core.bridge) return 'Почините мост у переправы.'
  return 'Дойдите до маяка на востоке.'
}

function mixHash(h, n) {
  h ^= n | 0
  return Math.imul(h, 16777619) >>> 0
}

function computeHash(world, core) {
  let h = 2166136261
  h = mixHash(h, core.x)
  h = mixHash(h, core.y)
  h = mixHash(h, core.gathered ? 1 : 0)
  h = mixHash(h, core.bridge ? 1 : 0)
  h = mixHash(h, core.won ? 1 : 0)
  for (const [wx, wy, tile] of world.edits()) {
    h = mixHash(h, wx)
    h = mixHash(h, wy)
    h = mixHash(h, tile)
  }
  return h.toString(16)
}

function questTiles(world, gathered, bridge) {
  for (let wx = CORRIDOR_X0; wx <= CORRIDOR_X1; wx++) {
    world.setTile(wx, CORRIDOR_Y, T.SAND)
  }
  world.setTile(DRIFT.x, DRIFT.y, gathered ? T.SAND : T.DRIFT)
  world.setTile(BRIDGE.x, BRIDGE.y, bridge ? T.BRIDGE_OK : T.BRIDGE_BAD)
  world.setTile(BEACON.x, BEACON.y, T.BEACON)
}

function walkableTile(tile, gathered, bridge) {
  if (tile === T.WATER || tile === T.ROCK) return false
  if (tile === T.BRIDGE_BAD) return gathered
  if (tile === T.DRIFT) return true
  return true
}

function onEnter(world, core) {
  if (core.x === DRIFT.x && core.y === DRIFT.y && !core.gathered) {
    core.gathered = true
    world.setTile(DRIFT.x, DRIFT.y, T.SAND)
    core.message = 'Доски подобраны.'
    questTiles(world, core.gathered, core.bridge)
  }
  if (
    core.x === BRIDGE.x &&
    core.y === BRIDGE.y &&
    core.gathered &&
    !core.bridge
  ) {
    core.bridge = true
    world.setTile(BRIDGE.x, BRIDGE.y, T.BRIDGE_OK)
    core.message = 'Мост починен.'
    questTiles(world, core.gathered, core.bridge)
  }
  if (core.x === BEACON.x && core.y === BEACON.y && core.bridge) {
    core.won = true
    core.message = 'Маяк снова горит!'
  }
}

export async function createCoast(save = null, {loadDelay = 0} = {}) {
  const world = createWorldgen({seed: SEED, size: CHUNK})
  const core = {
    x: START.x,
    y: START.y,
    gathered: false,
    bridge: false,
    won: false,
    message: '',
  }
  if (save) {
    if (save.v!==SAVE_V||!Number.isInteger(save.x)||!Number.isInteger(save.y)||!inWorld(save.x,save.y)||save.bridge&&!save.gathered||save.won&&!save.bridge) throw new Error('bad coast save')
    core.x = save.x
    core.y = save.y
    core.gathered = !!save.gathered
    core.bridge = !!save.bridge
    core.won = !!save.won
    core.message = typeof save.message === 'string' ? save.message : ''
    world.restore(save.edits ?? [])
    questTiles(world, core.gathered, core.bridge)
  } else {
    questTiles(world, core.gathered, core.bridge)
  }

  let focusGen = 0
  let frame = 0
  let disposed = false
  let currentChunk = null

  const regions = createRegions({
    limit: 9,
    async load(cx, cy, signal) {
      if (loadDelay > 0) {
        await new Promise((res, rej) => {
          const t = setTimeout(res, loadDelay)
          signal.addEventListener('abort', () => {
            clearTimeout(t)
            rej(signal.reason ?? new Error('Aborted'))
          })
        })
      }
      if (signal.aborted) throw signal.reason ?? new Error('Aborted')
      return world.chunk(cx, cy)
    },
    release() {},
  })

  async function syncFocus() {
    if (disposed) return
    const gen = ++focusGen
    const rcx = Math.floor(core.x / CHUNK)
    const rcy = Math.floor(core.y / CHUNK)
    if(currentChunk===rcx+','+rcy)return
    await regions.focus(rcx, rcy, RADIUS)
    if (gen !== focusGen || disposed) return
    currentChunk=rcx+','+rcy
  }

  function cell(x,y) {
    const chunk=regions.get(x>>4,y>>4)
    return chunk?.tiles[(y%CHUNK)*CHUNK+(x%CHUNK)]??T.WATER
  }

  function state() {
    return {
      x: core.x,
      y: core.y,
      goal: goalText(core),
      message: core.message,
      won: core.won,
      loaded: regions.keys().length,
      gathered: core.gathered,
      bridge: core.bridge,
      hash: computeHash(world, core),
    }
  }

  function snapshot() {
    return {
      v: SAVE_V,
      x: core.x,
      y: core.y,
      gathered: core.gathered,
      bridge: core.bridge,
      won: core.won,
      message: core.message,
      edits: world.edits(),
    }
  }

  async function tryStep(nx, ny) {
    if (disposed || core.won) return false
    if (!inWorld(nx, ny)) return false
    const tile = cell(nx, ny)
    if (!walkableTile(tile, core.gathered, core.bridge)) return false
    core.x = nx
    core.y = ny
    core.message = ''
    onEnter(world, core)
    const changed=regions.get(nx>>4,ny>>4)
    if(changed)changed.tiles[(ny%CHUNK)*CHUNK+(nx%CHUNK)]=world.tile(nx,ny)
    await syncFocus()
    return true
  }

  async function move(dx, dy) {
    if (!Number.isInteger(dx) || !Number.isInteger(dy)) return false
    if (Math.abs(dx) + Math.abs(dy) !== 1) return false
    return tryStep(core.x + dx, core.y + dy)
  }

  async function target(vx, vy) {
    if (
      !Number.isInteger(vx) ||
      !Number.isInteger(vy) ||
      vx < 0 ||
      vy < 0 ||
      vx >= VIEW_W ||
      vy >= VIEW_H
    ) {
      return false
    }
    const cam = camera(core.x, core.y)
    const tx = cam.cx + vx
    const ty = cam.cy + vy
    if (!inWorld(tx, ty)) return false
    const from=(core.y-cam.cy)*VIEW_W+core.x-cam.cx
    const costs=Uint8Array.from({length:VIEW_W*VIEW_H},(_,i)=>{
      const tile=cell(cam.cx+i%VIEW_W,cam.cy+Math.floor(i/VIEW_W))
      return Number(walkableTile(tile,core.gathered,core.bridge))
    })
    const cells=grid.path(from,vy*VIEW_W+vx,costs)
    if (cells.length < 2) return false
    for (let i = 1; i < cells.length; i++) {
      const cell = cells[i]
      const nx = cam.cx+cell%VIEW_W
      const ny = cam.cy+Math.floor(cell/VIEW_W)
      if (!(await tryStep(nx, ny))) return false
      if (core.won) return true
    }
    return true
  }

  function draw(ctx) {
    if (!ctx) return
    frame++
    const {cx,cy}=camera(core.x, core.y)
    const shapes=['~',',','.','#','~','=',',',',']
    const rows=Array.from({length:VIEW_H},(_,y)=>
      Array.from({length:VIEW_W},(_,x)=>shapes[cell(cx+x,cy+y)]).join(''))
    for(let y=0;y<VIEW_H;y++)for(let x=0;x<VIEW_W;x++){
      const ox=x*TILE,oy=y*TILE
      drawTerrain(ctx,ox,oy,rows,x,y,'port',frame)
      const tile=cell(cx+x,cy+y)
      if(tile===T.BEACON)drawLamp(ctx,ox,oy,frame)
      if(tile===T.DRIFT||tile===T.BRIDGE_BAD){
        const w=tile===T.DRIFT?12:5
        for(let i=0;i<3;i++){
          ctx.fillStyle='#462f24'
          ctx.fillRect(ox+1+i,oy+3+4*i,w,4)
          ctx.fillStyle='#edaa5c'
          ctx.fillRect(ox+1+i,oy+3+4*i,w,2)
        }
        ctx.fillStyle='#ffe994'
        ctx.fillRect(ox+7,oy-2+(frame>>2&1),3,3)
      }
    }
    drawHero(ctx,(core.x-cx)*TILE,(core.y-cy)*TILE,'right',frame)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    focusGen++
    regions.dispose()
  }

  await syncFocus()

  return {move, target, state, save:snapshot, draw, dispose}
}