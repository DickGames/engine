// Hand-pixeled Lantern adventure world (320×192, 20×12 @ 16px). Canvas2D integer pixels only.

const COLS = 20
const ROWS = 12
const S = 16

function R(ctx, x, y, w, h, c) {
  if (!c) return
  ctx.fillStyle = c
  ctx.fillRect(x | 0, y | 0, w | 0, h | 0)
}

function P(ctx, x, y, c) {
  R(ctx, x, y, 1, 1, c)
}

function tile(rows, x, y) {
  if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return '#'
  const row = rows[y]
  return row ? row[x] ?? '#' : '#'
}

function h(x, y) {
  return ((x * 374761393) ^ (y * 668265263)) >>> 0
}

const THEME = {
  port: {
    ground: ['#4b9677', '#4a9274', '#478b6b'],
    groundHi: '#7ab8a8',
    road: ['#8a7860', '#6e5e4a', '#a89478'],
    bridge: ['#9a7048', '#6a4828', '#c4a070'],
    water: ['#1a5878', '#247090', '#0e3e58'],
    foam: '#b8ece4',
    wave: '#d8f8f4',
    block: ['#5a6870', '#404850', '#788890'],
    flower: '#e8a0c0',
    grass: '#3d8a70',
  },
  pine: {
    ground: ['#2d7044', '#245a38', '#1e4a2e'],
    groundHi: '#48a060',
    road: ['#6a5a40', '#524830', '#827050'],
    bridge: ['#8a6840', '#5c3c20', '#b09060'],
    water: ['#1a4858', '#206070', '#123038'],
    foam: '#90d0c8',
    wave: '#c0f0e8',
    block: ['#1a3020', '#2d5028', '#4a8048'],
    trunk: ['#4a3020', '#2a1810'],
    flower: '#f078a8',
    grass: '#38a050',
  },
  cave: {
    ground: ['#5a4a68', '#4a3c58', '#3a3048'],
    groundHi: '#786888',
    road: ['#6a5a50', '#524840', '#807068'],
    bridge: ['#7a6048', '#504030', '#a08868'],
    water: ['#1a4858', '#286878', '#143040'],
    foam: '#68b0c0',
    wave: '#a0e0f0',
    block: ['#2a2030', '#1a1420', '#3a3040'],
    crystal: '#40e8f0',
    moss: '#3a6858',
    flower: '#c090d8',
    grass: '#4a5868',
  },
  hut: {
    ground: ['#9a7858', '#806040', '#6a5034'],
    groundHi: '#b89870',
    road: ['#7a6048', '#5e4834', '#967a58'],
    bridge: ['#8a6840', '#604828', '#b49868'],
    water: ['#485868', '#586878', '#384450'],
    foam: '#a8c0d0',
    wave: '#d0e8f8',
    block: ['#5a3828', '#3a2418', '#7a5038'],
    flower: '#e88898',
    grass: '#6a8848',
  },
}

function theme(zoneId) {
  return THEME[zoneId] ?? THEME.port
}

function shoreMask(rows, x, y) {
  let m = 0
  if (tile(rows, x, y - 1) === '~') m |= 1
  if (tile(rows, x, y + 1) === '~') m |= 2
  if (tile(rows, x - 1, y) === '~') m |= 4
  if (tile(rows, x + 1, y) === '~') m |= 8
  return m
}

function drawGroundTexture(ctx, ox, oy, cx, cy, pal, ch) {
  const base = pal.ground[h(cx, cy) % pal.ground.length]
  R(ctx, ox, oy, S, S, base)
  const hi = pal.groundHi
  const n = h(cx, cy) & 7
  if (n === 0) R(ctx, ox + 3, oy + 5, 2, 1, hi)
  if (n === 1) R(ctx, ox + 10, oy + 11, 3, 1, hi)
  if (n === 2) P(ctx, ox + 7, oy + 8, hi)
  if (ch === '.' && (h(cx + 1, cy) & 3) === 0) {
    R(ctx, ox + 12, oy + 13, 2, 3, pal.grass)
    P(ctx, ox + 13, oy + 12, pal.groundHi)
  }
  if (ch === '.' && (h(cx, cy + 2) & 5) === 1) {
    P(ctx, ox + 4, oy + 3, pal.flower)
    P(ctx, ox + 5, oy + 2, '#f8c8d8')
    P(ctx, ox + 3, oy + 3, pal.flower)
  }
}

function drawRoad(ctx, ox, oy, cx, cy, pal) {
  const c = pal.road
  R(ctx, ox, oy, S, S, c[0])
  R(ctx, ox + 2, oy + 6, S - 4, 2, c[1])
  R(ctx, ox + 2, oy + 10, S - 4, 1, c[1])
  if ((h(cx, cy) & 1) === 0) R(ctx, ox + 6, oy + 2, 4, S - 4, c[2])
  else R(ctx, ox + 1, oy + 4, 2, 6, c[2])
}

function drawBridge(ctx, ox, oy, pal, frame) {
  const b = pal.bridge
  R(ctx, ox, oy, S, S, pal.water[1])
  R(ctx, ox + 1, oy + 4, S - 2, 2, b[2])
  for (let i = 0; i < 4; i++) {
    R(ctx, ox + 2 + i * 3, oy + 6, 2, 6, b[0])
    R(ctx, ox + 2 + i * 3, oy + 5, 2, 1, b[1])
  }
  R(ctx, ox, oy + 12, S, 2, b[1])
  const gl = (frame >> 2) % 4
  if (gl === 0) P(ctx, ox + 7, oy + 8, '#e8d0a0')
}

function drawWater(ctx, ox, oy, cx, cy, pal, frame) {
  const w = pal.water
  R(ctx, ox, oy, S, S, w[0])
  const shift = (frame + cx * 3) % 6
  for (let i = 0; i < 3; i++) {
    const yy = oy + 3 + i * 4 + shift
    if (yy < oy + S - 1) R(ctx, ox + 2 + ((cx + i) % 4), yy, 7, 1, w[2])
  }
  R(ctx, ox + 1 + (frame % 8), oy + 7 + (cx % 3), 4, 1, pal.foam)
  if (((frame + cx + cy) & 15) === 0) {
    P(ctx, ox + 8 + (h(cx, cy) & 3), oy + 3 + (h(cx, cy >> 1) & 3), pal.wave)
  }
}

function drawShoreEdges(ctx, ox, oy, rows, x, y, pal) {
  const m = shoreMask(rows, x, y)
  const f = pal.foam
  const d = pal.water[0]
  if (m & 1) R(ctx, ox, oy, S, 2, f), R(ctx, ox, oy + 2, S, 1, d)
  if (m & 2) R(ctx, ox, oy + S - 2, S, 2, f)
  if (m & 4) R(ctx, ox, oy, 2, S, f)
  if (m & 8) R(ctx, ox + S - 2, oy, 2, S, f)
}

function drawBlockPort(ctx, ox, oy, cx, cy, pal) {
  const b = pal.block
  R(ctx, ox + 2, oy + 6, S - 4, S - 6, b[0])
  R(ctx, ox + 4, oy + 4, S - 8, 4, b[2])
  R(ctx, ox + 6, oy + 2, 4, 3, b[1])
  P(ctx, ox + 7, oy + 3, b[2])
  if ((h(cx, cy) & 3) === 0) R(ctx, ox + 1, oy + 10, 3, 4, b[1])
}

function drawBlockPine(ctx, ox, oy, cx, cy, pal) {
  const t = pal.trunk
  R(ctx, ox + 6, oy + 9, 4, 7, t[0])
  R(ctx, ox + 7, oy + 10, 2, 5, t[1])
  const g = pal.block
  R(ctx, ox + 3, oy + 2, 10, 5, g[2])
  R(ctx, ox + 2, oy + 5, 12, 4, g[1])
  R(ctx, ox + 4, oy + 1, 8, 3, g[2])
  R(ctx, ox + 5, oy, 6, 2, g[2])
  P(ctx, ox + 6, oy + 3, g[2])
  P(ctx, ox + 9, oy + 6, '#5aa858')
  if ((h(cx, cy) & 7) === 2) P(ctx, ox + 4, oy + 8, pal.flower)
}

function drawBlockCave(ctx, ox, oy, cx, cy, pal) {
  const b = pal.block
  R(ctx, ox, oy + 4, S, S - 4, b[0])
  R(ctx, ox + 2, oy + 2, S - 4, 6, b[2])
  for (let i = 0; i < 4; i++) {
    const sx = (h(cx + i, cy) & 7) + 2
    R(ctx, ox + sx, oy, 2, 6 + (i & 1) * 3, b[1])
  }
  if ((h(cx, cy) & 3) === 0) R(ctx, ox + 10, oy + 12, 4, 3, pal.moss)
}

function drawBlockHut(ctx, ox, oy, pal) {
  const b = pal.block
  R(ctx, ox, oy, S, S, b[0])
  for (let x = 0; x < S; x += 4) {
    R(ctx, ox + x, oy, 3, S, b[2])
    R(ctx, ox + x + 1, oy + 2, 1, S - 4, b[1])
  }
  R(ctx, ox, oy, S, 2, b[1])
  R(ctx, ox + 2, oy + 8, 4, 6, '#2a1810')
}

function drawTerrain(ctx, ox, oy, rows, x, y, zoneId, frame) {
  const pal = theme(zoneId)
  const ch = tile(rows, x, y)
  if (ch === '~') {
    drawWater(ctx, ox, oy, x, y, pal, frame)
    return
  }
  if (ch === ',') {
    drawRoad(ctx, ox, oy, x, y, pal)
    drawShoreEdges(ctx, ox, oy, rows, x, y, pal)
    return
  }
  if (ch === '=') {
    drawBridge(ctx, ox, oy, pal, frame)
    return
  }
  if (ch === '#') {
    R(ctx, ox, oy, S, S, pal.block[1])
    if (zoneId === 'pine') drawBlockPine(ctx, ox, oy, x, y, pal)
    else if (zoneId === 'cave') drawBlockCave(ctx, ox, oy, x, y, pal)
    else if (zoneId === 'hut') drawBlockHut(ctx, ox, oy, pal)
    else drawBlockPort(ctx, ox, oy, x, y, pal)
    return
  }
  drawGroundTexture(ctx, ox, oy, x, y, pal, ch)
  drawShoreEdges(ctx, ox, oy, rows, x, y, pal)
}

function drawKeeper(ctx, ox, oy, frame) {
  const sh = '#1a1420'
  R(ctx, ox + 4, oy + 14, 8, 2, sh)
  R(ctx, ox + 5, oy + 4, 6, 10, '#6a5848')
  R(ctx, ox + 6, oy + 5, 4, 8, '#8a7868')
  R(ctx, ox + 5, oy + 2, 6, 4, '#d0c8b8')
  R(ctx, ox + 6, oy + 3, 4, 2, '#e8e0d0')
  P(ctx, ox + 6, oy + 4, '#2a2030')
  P(ctx, ox + 9, oy + 4, '#2a2030')
  R(ctx, ox + 4, oy + 6, 1, 6, '#4a4038')
  R(ctx, ox + 11, oy + 7, 2, 5, '#5a4838')
  if ((frame & 24) < 12) P(ctx, ox + 12, oy + 9, '#e8d8c0')
}

function drawLamp(ctx, ox, oy, frame) {
  R(ctx, ox + 6, oy + 12, 4, 4, '#3a3028')
  R(ctx, ox + 5, oy + 4, 6, 8, '#c8c0b0')
  R(ctx, ox + 6, oy + 2, 4, 3, '#4a4a50')
  const pulse = (frame & 7) < 4
  R(ctx, ox + 4, oy + 6, 8, 6, pulse ? '#ffe888' : '#ffc840')
  R(ctx, ox + 5, oy + 7, 6, 4, pulse ? '#fff8c0' : '#ffe080')
  if (pulse) {
    P(ctx, ox + 3, oy + 5, '#fffae0')
    P(ctx, ox + 12, oy + 8, '#fff0a0')
  }
}

function drawDoor(ctx, ox, oy) {
  R(ctx, ox + 3, oy + 2, 10, 14, '#5a3828')
  R(ctx, ox + 4, oy + 3, 8, 12, '#6a4830')
  R(ctx, ox + 5, oy + 4, 6, 10, '#4a2818')
  R(ctx, ox + 6, oy + 6, 4, 8, '#3a2010')
  R(ctx, ox + 10, oy + 10, 2, 2, '#d4a840')
  R(ctx, ox + 2, oy + 1, 12, 2, '#7a5840')
}

function drawExit(ctx, ox, oy) {
  R(ctx, ox + 7, oy + 14, 2, 2, '#3a3028')
  R(ctx, ox + 4, oy + 4, 8, 10, '#6a5038')
  R(ctx, ox + 5, oy + 2, 6, 3, '#c83030')
  R(ctx, ox + 6, oy + 3, 4, 1, '#f05858')
  R(ctx, ox + 6, oy + 6, 4, 6, '#e8e0c8')
  P(ctx, ox + 7, oy + 8, '#2a4030')
  P(ctx, ox + 8, oy + 9, '#2a4030')
}

function drawHerb(ctx, ox, oy, frame) {
  R(ctx, ox + 7, oy + 12, 2, 3, '#3a6838')
  R(ctx, ox + 6, oy + 9, 4, 3, '#48a050')
  P(ctx, ox + 5, oy + 7, '#f0a0c0')
  P(ctx, ox + 8, oy + 6, '#f888b0')
  P(ctx, ox + 7, oy + 5, '#ffc8d8')
  if ((frame & 31) === (ox & 31)) P(ctx, ox + 9, oy + 8, '#ffffff')
}

function drawCrystal(ctx, ox, oy, frame) {
  R(ctx, ox + 5, oy + 12, 6, 3, '#1a3040')
  const blink = (frame + ox) & 15
  const core = blink < 4 ? '#a0ffff' : blink < 8 ? '#40e8f0' : '#28c8d8'
  R(ctx, ox + 7, oy + 3, 2, 9, core)
  R(ctx, ox + 5, oy + 6, 6, 4, '#50f0f8')
  R(ctx, ox + 6, oy + 4, 4, 6, '#70f8ff')
  P(ctx, ox + 7, oy + 2, '#e8ffff')
  if (blink < 6) {
    P(ctx, ox + 4, oy + 7, '#b0ffff')
    P(ctx, ox + 10, oy + 5, '#90f0ff')
  }
}

function drawCrab(ctx, ox, oy, frame) {
  const hop = (frame & 23) < 3 ? 1 : 0
  const sh = '#2a1010'
  R(ctx, ox + 3, oy + 12 - hop, 10, 2, sh)
  R(ctx, ox + 4, oy + 8 - hop, 8, 5, '#c83030')
  R(ctx, ox + 5, oy + 7 - hop, 6, 2, '#e85048')
  R(ctx, ox + 2, oy + 9 - hop, 3, 3, '#a02020')
  R(ctx, ox + 11, oy + 9 - hop, 3, 3, '#a02020')
  P(ctx, ox + 6, oy + 9 - hop, '#101010')
  P(ctx, ox + 9, oy + 9 - hop, '#101010')
  R(ctx, ox + 3, oy + 11 - hop, 2, 2, '#e04040')
  R(ctx, ox + 11, oy + 11 - hop, 2, 2, '#e04040')
}

function drawChest(ctx, ox, oy) {
  R(ctx, ox + 3, oy + 8, 10, 6, '#8a6830')
  R(ctx, ox + 4, oy + 6, 8, 3, '#a88038')
  R(ctx, ox + 3, oy + 13, 10, 2, '#5a4018')
  R(ctx, ox + 3, oy + 9, 10, 2, '#4a3010')
  R(ctx, ox + 7, oy + 9, 2, 2, '#d4b040')
  R(ctx, ox + 5, oy + 7, 6, 1, '#c89848')
  P(ctx, ox + 6, oy + 7, '#f0e0a0')
}

function drawObject(ctx, kind, ox, oy, frame) {
  if (kind === 'keeper') drawKeeper(ctx, ox, oy, frame)
  else if (kind === 'lamp') drawLamp(ctx, ox, oy, frame)
  else if (kind === 'door') drawDoor(ctx, ox, oy)
  else if (kind === 'exit') drawExit(ctx, ox, oy)
  else if (kind === 'herb') drawHerb(ctx, ox, oy, frame)
  else if (kind === 'crystal') drawCrystal(ctx, ox, oy, frame)
  else if (kind === 'crab') drawCrab(ctx, ox, oy, frame)
  else if (kind === 'chest') drawChest(ctx, ox, oy)
}

function drawHero(ctx, ox, oy, dir, frame) {
  const sh = '#1a1828'
  const walk = (frame >> 2) & 1
  const bob = walk ? 1 : 0
  R(ctx, ox + 4, oy + 13 + bob, 8, 2, sh)
  R(ctx, ox + 5, oy + 8 + bob, 6, 6, '#2a3a68')
  R(ctx, ox + 6, oy + 9 + bob, 4, 4, '#3a4a78')
  R(ctx, ox + 5, oy + 6 + bob, 6, 3, '#e8c8a0')
  R(ctx, ox + 6, oy + 7 + bob, 4, 2, '#f0d8b8')
  P(ctx, ox + 6, oy + 7 + bob, '#2a2030')
  P(ctx, ox + 9, oy + 7 + bob, '#2a2030')
  R(ctx, ox + 4, oy + 3 + bob, 8, 4, '#141c3a')
  R(ctx, ox + 5, oy + 4 + bob, 6, 2, '#1a2850')
  R(ctx, ox + 7, oy + 2 + bob, 2, 2, '#141c3a')
  const scarf = '#e87828'
  const scarfHi = '#ff9838'
  R(ctx, ox + 4, oy + 9 + bob, 2, 5, scarf)
  R(ctx, ox + 3, oy + 10 + bob, 2, 3, scarfHi)
  if (dir === 'left') R(ctx, ox + 2, oy + 11 + bob, 3, 2, scarfHi)
  if (dir === 'right') R(ctx, ox + 11, oy + 11 + bob, 3, 2, scarfHi)
  if (dir === 'up') R(ctx, ox + 5, oy + 5 + bob, 6, 2, scarf)
  if (dir === 'down') R(ctx, ox + 6, oy + 12 + bob, 4, 2, scarfHi)
  const arm = dir === 'left' ? -1 : dir === 'right' ? 1 : 0
  R(ctx, ox + 6 + arm, oy + 10 + bob, 3, 3, '#f0d060')
  R(ctx, ox + 7 + arm, oy + 9 + bob, 2, 2, '#fff8c0')
  if ((frame & 8) < 4) P(ctx, ox + 8 + arm, oy + 8 + bob, '#fffae8')
  if (walk) {
    if (dir === 'down' || dir === 'up') {
      R(ctx, ox + 5, oy + 14, 2, 2, '#1a2850')
      R(ctx, ox + 9, oy + 13, 2, 2, '#1a2850')
    } else {
      R(ctx, ox + 5 + (dir === 'left' ? -1 : 0), oy + 14, 2, 2, '#1a2850')
      R(ctx, ox + 9 + (dir === 'right' ? 1 : 0), oy + 13, 2, 2, '#1a2850')
    }
  } else {
    R(ctx, ox + 6, oy + 14, 2, 2, '#1a2850')
    R(ctx, ox + 8, oy + 14, 2, 2, '#1a2850')
  }
}

export function drawWorld(ctx, zone, state, frame) {
  const rows = zone.rows
  const zid = zone.id
  const f = frame | 0
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      drawTerrain(ctx, x * S, y * S, rows, x, y, zid, f)
    }
  }
  if (zid === 'port') {
    // Roof, gables and windows around the hut entrance.
    const x=9*S
    R(ctx,x-14,19,44,29,'#413340')
    R(ctx,x-12,22,40,23,'#c58a58')
    for(let i=0;i<4;i++) R(ctx,x-12,27+i*5,40,1,'#996545')
    R(ctx,x+17,4,6,14,'#8c6356')
    R(ctx,x+16,4,8,3,'#523d45')
    for(let i=0;i<6;i++){
      R(ctx,x-18+i*3,25-i*4,52-i*6,5,'#773738')
      R(ctx,x-18+i*3,24-i*4,52-i*6,4,i%2?'#b54736':'#dc613d')
      R(ctx,x-18+i*3,24-i*4,3,3,'#ffa457')
    }
    for(const xx of [x-9,x+18]){
      R(ctx,xx,32,7,8,'#6a3b37')
      R(ctx,xx+1,33,5,5,'#ffd67b')
      R(ctx,xx+3,33,1,5,'#a25b36')
    }
    // White masonry tower and a copper lantern room.
    R(ctx,65,94,14,31,'#553c40')
    R(ctx,66,95,12,29,'#ddd6bb')
    R(ctx,66,99,12,7,'#c94c3d')
    R(ctx,75,95,3,29,'#994538')
    R(ctx,64,91,16,5,'#493745')
    R(ctx,67,85,10,7,state.won?'#fff4a7':'#7bb5ae')
    R(ctx,64,83,16,3,'#993c37')
    R(ctx,67,80,10,3,'#da5637')
    R(ctx,71,77,2,4,'#ffda81')
  }
  const objects = state.objects
  for (let i = 0; i < objects.length; i++) {
    const o = objects[i]
    drawObject(ctx, o.kind, (o.x | 0) * S, (o.y | 0) * S, f)
  }
  drawHero(ctx, (state.x | 0) * S, (state.y | 0) * S, state.dir, f)
}
export {drawHero, drawLamp, drawTerrain}
