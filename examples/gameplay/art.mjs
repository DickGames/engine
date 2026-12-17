// Lighthouse harbor cafe — 640×360 cozy pixel scene (Canvas 2D, integer pixels).

export const W = 640
export const H = 360

function R(ctx, x, y, w, h, c) {
  if (!c) return
  ctx.fillStyle = c
  ctx.fillRect(x | 0, y | 0, w | 0, h | 0)
}

function P(ctx, x, y, c) {
  R(ctx, x, y, 1, 1, c)
}

const SKY = ['#1e1538', '#3d2858', '#7a3848', '#c85838', '#e88848', '#f8c878', '#ffe8b0']
const SEA = ['#142838', '#1e4060', '#286888', '#3078a0']
const SEA_D = ['#0e1820', '#162830', '#1e3848']

function drawSky(ctx, tick, rain) {
  const h = 148
  const bands = SKY.length
  for (let i = 0; i < bands; i++) {
    const y0 = (i * h) / bands
    const y1 = ((i + 1) * h) / bands
    R(ctx, 0, y0, W, y1 - y0 + 1, rain ? SKY[Math.min(i + 1, bands - 1)] : SKY[i])
  }
  const sunX = 420
  const sunY = 72
  const pulse = 1 + Math.sin(tick * 0.04) * 0.06
  const r = 28 * pulse
  const g = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, r * 2.2)
  g.addColorStop(0, '#fff8d0')
  g.addColorStop(0.35, '#ffd080')
  g.addColorStop(0.7, 'rgba(255,140,60,0.35)')
  g.addColorStop(1, 'rgba(255,100,40,0)')
  ctx.fillStyle = g
  ctx.fillRect(sunX - r * 2.5, sunY - r * 2.5, r * 5, r * 5)
  R(ctx, sunX - 14, sunY - 14, 28, 28, '#ffe8a8')
  R(ctx, sunX - 10, sunY - 10, 20, 20, '#fff0c0')
  for (let i = 0; i < 5; i++) {
    const cx = 80 + i * 130 + ((tick >> 3) + i * 17) % 40
    const cy = 36 + (i % 3) * 14
    R(ctx, cx, cy, 48 + (i % 2) * 20, 12, 'rgba(255,220,180,0.22)')
    R(ctx, cx + 8, cy + 4, 32, 8, 'rgba(255,200,160,0.18)')
  }
}

function drawSea(ctx, tick, rain) {
  const y0 = 138
  const pal = rain ? SEA_D : SEA
  for (let y = y0; y < H; y++) {
    const t = (y - y0) / (H - y0)
    const i = Math.min(pal.length - 1, (t * pal.length) | 0)
    R(ctx, 0, y, W, 1, pal[i])
  }
  for (let y = y0; y < 200; y++) {
    const t = (y - y0) / 62
    const a = (1 - t) * (rain ? 0.12 : 0.28)
    if (a <= 0) continue
    const band = ((y - y0) >> 1) % SKY.length
    ctx.fillStyle = SKY[SKY.length - 1 - band]
    ctx.globalAlpha = a
    R(ctx, 0, y, W, 1, ctx.fillStyle)
    ctx.globalAlpha = 1
  }
  const wave = (tick * 0.15) % 24
  for (let x = 0; x < W; x += 3) {
    const wy = y0 + 28 + Math.sin((x + wave) * 0.08) * 2 + Math.sin((x + tick) * 0.02) * 1
    P(ctx, x, wy | 0, '#50a8c8')
    if (!rain && (x + tick) % 11 === 0) P(ctx, x + 1, (wy + 1) | 0, '#90d8f0')
  }
  for (let x = 0; x < W; x += 8) {
    const spec = y0 + 42 + Math.sin((x + tick * 2) * 0.05) * 1.5
    if (!rain) P(ctx, x, spec | 0, 'rgba(255,220,160,0.45)')
  }
}

function drawCliff(ctx) {
  R(ctx, 488, 88, 152, 72, '#3a3228')
  R(ctx, 494, 92, 8, 64, '#2e2820')
  R(ctx, 502, 78, 128, 24, '#5c5048')
  R(ctx, 508, 82, 4, 18, '#4a4038')
  R(ctx, 512, 68, 108, 18, '#6a5c50')
  R(ctx, 518, 72, 96, 6, '#7a6858')
  for (let i = 0; i < 10; i++) {
    const ly = 94 + (i % 4) * 14
    R(ctx, 500 + (i % 5) * 26, ly, 18, 3, i % 2 ? '#554840' : '#453830')
    P(ctx, 500 + i * 14, 96 + (i % 3) * 4, '#3a3228')
    P(ctx, 520 + i * 12, 104 + (i % 2) * 5, '#554840')
  }
  R(ctx, 618, 90, 22, 70, '#2a2418')
}

function drawLighthouse(ctx, tick, won) {
  const bx = 548
  const by = 52
  R(ctx, bx - 6, by + 86, 28, 12, '#3a3028')
  for (let b = 0; b < 5; b++) {
    const by0 = by + 12 + b * 14
    const red = b % 2 === 0
    R(ctx, bx, by0, 16, 12, red ? '#d04040' : '#f0ece4')
    R(ctx, bx + 15, by0 + 2, 2, 8, red ? '#a02828' : '#d8d0c8')
    R(ctx, bx - 1, by0 + 1, 1, 10, '#807870')
  }
  R(ctx, bx - 1, by, 18, 14, '#b83030')
  R(ctx, bx + 2, by + 2, 12, 8, '#d04040')
  R(ctx, bx + 5, by - 4, 6, 6, '#e84848')
  const lampOn = !won || (tick % 60) < 48
  R(ctx, bx + 3, by + 14, 10, 6, lampOn ? '#ffe878' : '#806850')
  if (lampOn) {
    P(ctx, bx + 7, by + 10, '#fff8c0')
    const angle = (tick * 0.06) % (Math.PI * 2)
    ctx.save()
    ctx.translate(bx + 8, by + 16)
    ctx.rotate(angle)
    ctx.globalAlpha = won ? 0.55 : 0.35
    ctx.fillStyle = 'rgba(255,248,192,0.38)'
    R(ctx, 0, -3, 140, 6, ctx.fillStyle)
    ctx.fillStyle = 'rgba(255,232,160,0.5)'
    R(ctx, 0, -1, 120, 2, ctx.fillStyle)
    ctx.restore()
    ctx.globalAlpha = 1
  }
  R(ctx, bx + 6, by + 32, 4, 6, '#607080')
  R(ctx, bx + 6, by + 52, 4, 6, '#607080')
}

// Reflect the actual pier before drawing the boat. Sample short horizontal
// strips so the water responds to the cook, lamps, rain and sunset.
function drawHarbor(ctx, tick, rain) {
  const sea = ctx.createLinearGradient(0,184,0,H)
  sea.addColorStop(0,'#0e2133')
  sea.addColorStop(.55,rain?'#193445':'#1d5569')
  sea.addColorStop(1,rain?'#102431':'#113148')
  R(ctx,0,184,W,H-184,sea)
  for (let i=0;i<11;i++) {
    const x=18+i*58
    R(ctx,x,178,9,32,'#372332')
    R(ctx,x+2,183,2,26,'#75453c')
    R(ctx,x,203,9,8,'#111b29')
    R(ctx,x-4,209,16,2,'#55768a')
  }
  const time=tick*.12
  for(let d=0;d<148;d+=2){
    const dx=Math.round((Math.sin(d*1.7+time)+Math.sin(d*.22-time))*(2+d/17))
    ctx.globalAlpha=.48*(1-d/160)
    ctx.drawImage(ctx.canvas,0,207-d,W,2,dx,211+d,W,2)
  }
  ctx.globalAlpha=1
  for(let i=1;i<=360;i++){
    const x=(i*1777)%W,y=206+(i*i*17+i*7)%151
    const w=3+Math.abs(Math.round(Math.sin(time+i*11)*13))
    R(ctx,x+Math.sin(time+i)*4,y,w,1,i%3?'#96d6d83a':'#01152d80')
  }
  if(!rain)for (const x of [152,206,291,367,426,561]){
    for(let j=0;j<31;j++){
      const y=214+j*4
      const t=j*5+x
      const w=3+Math.round(8+8*Math.sin(t+time))
      ctx.globalAlpha=(1-j/32)*.65
      R(ctx,x+Math.cos(t*23+time)*(6+j*.6)-w/2,y,w,1+j%2,j%3?'#fc9b54':'#ffe29a')
    }
  }
  ctx.globalAlpha=1
  drawFishingBoat(ctx,tick,rain)
}

function drawFishingBoat(ctx, tick, rain) {
  const bx = 468
  const by = 218
  const bob = Math.sin(tick * 0.09) * 1.5
  const y = (by + bob) | 0
  R(ctx, bx - 48, y + 38, 130, 8, '#142838')
  for (let i = 0; i < 6; i++) {
    R(ctx, bx - 40 + i * 22, y + 30 + (i % 2), 18, 4, '#2a4838')
    P(ctx, bx - 36 + i * 22, y + 32, '#3a6850')
  }
  R(ctx, bx - 8, y + 8, 72, 26, '#6a4830')
  R(ctx, bx - 6, y + 6, 68, 4, '#8a6848')
  R(ctx, bx + 54, y + 14, 14, 18, '#5a3828')
  R(ctx, bx + 56, y + 2, 4, 14, '#4a3020')
  R(ctx, bx + 57, y - 18, 2, 22, '#788898')
  R(ctx, bx + 55, y - 20, 6, 4, '#90a0b0')
  R(ctx, bx - 42, y + 20, 14, 12, '#5a4030')
  R(ctx, bx - 40, y + 22, 10, 2, '#7a6040')
  R(ctx, bx - 20, y + 18, 16, 14, '#8b6838')
  R(ctx, bx - 18, y + 20, 4, 3, '#c87848')
  R(ctx, bx - 14, y + 20, 4, 3, '#88a848')
  R(ctx, bx + 4, y + 16, 18, 16, '#7a5530')
  for (let c = 0; c < 3; c++) {
    R(ctx, bx + 6 + c * 6, y + 14, 5, 5, '#6a4828')
    P(ctx, bx + 7 + c * 6, y + 15, '#98a8b0')
  }
  R(ctx, bx - 50, y + 12, 6, 10, '#4a3828')
  ctx.strokeStyle = rain ? '#3a3028' : '#5a4838'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(bx - 47, y + 14)
  ctx.lineTo(bx - 28, y + 4)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(bx + 8, y + 10)
  ctx.lineTo(bx + 52, y + 26)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(bx + 62, y + 22)
  ctx.quadraticCurveTo(bx + 72, y + 8, bx + 76, y - 6)
  ctx.stroke()
  P(ctx, bx + 76, y - 6, '#6a5850')
}

function drawDock(ctx) {
  const planks = [
    [0, 168, 220, 14], [218, 172, 200, 12], [414, 176, 226, 10],
  ]
  for (const [x, y, w, h] of planks) {
    R(ctx, x, y, w, h, '#5a3c22')
    for (let i = 0; i < w; i += 14) {
      R(ctx, x + i, y, 2, h, '#4a3018')
      R(ctx, x + i + 4, y + 1, 8, h - 2, '#7a5230')
      R(ctx, x + i + 3, y, 1, h, '#9a7048')
      P(ctx, x + i + 10, y + 2, '#8a6438')
    }
  }
  for (let i = 0; i < 9; i++) {
    const px = 24 + i * 68
    R(ctx, px, 158, 6, 22, '#6a4828')
    R(ctx, px + 1, 160, 4, 18, '#5a3820')
    R(ctx, px - 2, 156, 10, 4, '#8a6840')
  }
  R(ctx, 0, 178, W, 6, '#4a3018')
}

function drawCafeBuilding(ctx, closed) {
  R(ctx, 168, 108, 288, 72, '#6a4830')
  R(ctx, 162, 100, 300, 14, '#5a3828')
  for (let i = 0; i < 11; i++) {
    const tx = 168 + i * 26
    R(ctx, tx, 100, 13, 8, i % 2 ? '#7a5538' : '#6a4830')
    P(ctx, tx + 4, 102, i % 2 ? '#8a6848' : '#7a5838')
    R(ctx, tx + 1, 108, 11, 2, '#4a3018')
  }
  R(ctx, 156, 92, 312, 12, '#8b5a38')
  R(ctx, 150, 86, 324, 8, '#a07048')
  R(ctx, 154, 88, 320, 2, '#b88858')
  R(ctx, 172, 180, 120, 2, '#3a2818')
  const winLit = closed ? '#1a2030' : '#ffe8a0'
  const winGlow = closed ? '#2a2830' : '#ffd878'
  R(ctx, 192, 118, 36, 28, winGlow)
  R(ctx, 196, 122, 28, 20, winLit)
  R(ctx, 268, 118, 48, 40, winGlow)
  R(ctx, 272, 122, 40, 32, winLit)
  R(ctx, 348, 118, 36, 28, winGlow)
  R(ctx, 352, 122, 28, 20, winLit)
  R(ctx, 200, 120, 2, 18, '#6a4830')
  R(ctx, 214, 120, 2, 18, '#6a4830')
  R(ctx, 282, 124, 2, 26, '#5a3828')
  R(ctx, 298, 124, 2, 26, '#5a3828')
  if (closed) {
    R(ctx, 268, 118, 48, 40, '#4a3828')
    R(ctx, 272, 122, 40, 32, '#3a2818')
    for (let i = 0; i < 5; i++) R(ctx, 274 + i * 8, 124, 4, 28, '#5a4030')
  }
  R(ctx, 248, 148, 64, 32, '#4a3018')
  R(ctx, 252, 152, 56, 24, '#2a1810')
}

function drawStringLights(ctx, tick, closed) {
  if (closed) return
  const y = 98
  for (let x = 160; x < 468; x += 22) {
    const c = (x + tick) % 44 < 22 ? '#ffe080' : '#ff9040'
    const c2 = (x + tick) % 44 < 22 ? '#fff0b0' : '#ffb060'
    P(ctx, x, y, c2)
    P(ctx, x + 1, y, c)
    R(ctx, x-1, y, 4, 5, c2)
    if (((x-160) / 22) % 2 === 0) {
      ctx.globalAlpha = 0.28
      R(ctx, x - 3, y - 3, 8, 8, c)
      ctx.globalAlpha = 0.12
      R(ctx, x - 5, y + 4, 12, 10, c)
      ctx.globalAlpha = 1
    }
    if (x < 446) {
      ctx.strokeStyle = '#3a2818'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(x + 2, y)
      ctx.quadraticCurveTo(x + 12, y + 6, x + 20, y)
      ctx.stroke()
    }
  }
}

function drawMarketStall(ctx, phase, progress, tick) {
  const x = 36
  const y = 128
  R(ctx, x, y, 88, 52, '#7a5030')
  R(ctx, x - 4, y - 10, 96, 14, '#c84838')
  R(ctx, x - 2, y - 8, 92, 6, '#e06048')
  for (let i = 0; i < 5; i++) R(ctx, x + i * 18, y - 10, 9, 3, '#a83828')
  R(ctx, x + 8, y + 32, 28, 20, '#5a3820')
  R(ctx, x + 40, y + 36, 24, 16, '#6a4830')
  R(ctx, x + 12, y + 28, 8, 8, '#e8c040')
  R(ctx, x + 22, y + 30, 8, 6, '#60a848')
  R(ctx, x + 44, y + 30, 10, 8, '#d87838')
  const active = phase === 'market'
  const bob = active ? Math.sin(tick * 0.2) * 2 : 0
  drawCharacter(ctx, x + (active ? 52 + progress * 8 : 58), y + 22 + bob, tick, {
    hair: '#4a2818',
    skin: '#e8b888',
    shirt: '#4878a8',
    highlight: active,
  })
  if (active) {
    R(ctx, x + 62 + progress * 6, y + 26, 10, 8, '#c87830')
    P(ctx, x + 66, y + 24, '#88c050')
  }
}

function drawPantry(ctx, phase, progress, tick) {
  const x = 132
  const y = 122
  R(ctx, x, y, 48, 56, '#4a3018')
  R(ctx, x + 4, y + 4, 40, 48, '#3a2410')
  for (let row = 0; row < 4; row++) {
    R(ctx, x + 6, y + 8 + row * 11, 36, 2, '#6a4830')
    for (let col = 0; col < 4; col++) {
      const jar = (row + col + tick) % 7
      if (jar < 4) P(ctx, x + 10 + col * 8, y + 12 + row * 11, ['#d0a060', '#88a8c8', '#c87888', '#98c878'][jar])
    }
  }
  R(ctx, x + 16, y + 44, 16, 12, '#2a1810')
  const active = phase === 'pantry'
  const px = active ? x + 56 - progress * 20 : x + 62
  const py = y + 32 + (active ? Math.sin(tick * 0.18) * 1.5 : 0)
  drawCharacter(ctx, px, py, tick, {
    hair: '#282018',
    skin: '#d8a878',
    shirt: '#f0e8d8',
    apron: true,
    highlight: active,
  })
}

function drawKitchen(ctx, phase, progress, tick, absent) {
  const x = 248
  const y = 138
  R(ctx, x, y, 96, 44, '#5a4030')
  R(ctx, x + 8, y + 8, 48, 28, '#3a2820')
  R(ctx, x + 12, y + 4, 40, 8, '#4a3830')
  const fire = phase === 'cook' ? 0.6 + Math.sin(tick * 0.35) * 0.4 : 0.25
  R(ctx, x + 20, y + 30, 20, 10, '#2a1810')
  R(ctx, x + 22, y + 28, 16, 4, `rgba(255,${(120 + fire * 80) | 0},40,${0.5 + fire * 0.5})`)
  P(ctx, x + 26, y + 26, fire > 0.5 ? '#ffe060' : '#ff9040')
  P(ctx, x + 30, y + 25, fire > 0.7 ? '#fff0a0' : '#ffc040')
  if (phase === 'cook') {
    for (let i = 0; i < 5; i++) {
      const st = ((tick >> 2) + i * 3) % 11
      if (st < 8) {
        P(ctx, x + 24 + i * 3, y + 16 - st, 'rgba(255,248,240,0.5)')
        if (st > 2) P(ctx, x + 25 + i * 3, y + 15 - st, 'rgba(220,230,255,0.35)')
      }
    }
    R(ctx, x + 24, y + 20, 12, 8, '#607080')
    const fill = 8 * progress
    R(ctx, x + 25, y + 28 - fill, 10, fill, '#c87848')
  } else {
    R(ctx, x + 24, y + 22, 12, 6, '#708090')
  }
  R(ctx, x + 62, y + 12, 28, 32, '#787068')
  const active = phase === 'cook'
  if (absent && phase === 'serve') return
  drawCharacter(ctx, x + (active ? 38 : 44), y + 10 + (active ? Math.sin(tick * 0.25) * 2 : 0), tick, {
    hair: '#c84828',
    skin: '#e8b090',
    shirt: '#f8f0e0',
    apron: true,
    highlight: active,
    arm: active ? ((tick >> 2) % 4 < 2 ? 'stir' : 'up') : 'down',
  })
}

function drawDining(ctx, phase, progress, tick, won, absent) {
  R(ctx, 420, 154, 56, 32, '#7a5038')
  R(ctx, 424, 158, 20, 24, '#6a4830')
  R(ctx, 452, 158, 20, 24, '#6a4830')
  R(ctx, 496, 150, 64, 36, '#7a5538')
  R(ctx, 500, 154, 24, 28, '#6a4830')
  R(ctx, 528, 154, 24, 28, '#6a4830')
  R(ctx, 432, 148, 14, 10, '#d8c8a8')
  R(ctx, 508, 144, 16, 12, '#e8d8b8')
  drawCharacter(ctx, 538, 132, tick, {
    hair: '#283850',
    skin: '#d0a070',
    shirt: '#4868a0',
    sit: true,
    happy: won || phase === 'won',
  })
  const serving = phase === 'serve'
  if (absent) {
    if (serving) {
      const cx = 272 + progress * 180
      const cy = 148 + Math.sin(tick * 0.28) * 1.5
      drawCharacter(ctx, cx, cy, tick, {
        hair: '#c84828',
        skin: '#e8b090',
        shirt: '#f8f0e0',
        apron: true,
        highlight: true,
        tray: true,
        walk: (tick >> 1) % 2,
      })
    }
  } else {
    const wx = serving ? 380 + progress * 140 : 400
    const wy = 146 + (serving ? Math.sin(tick * 0.3) * 1.5 : 0)
    drawCharacter(ctx, wx, wy, tick, {
      hair: '#181008',
      skin: '#e8c0a0',
      shirt: '#f8f8f0',
      apron: true,
      highlight: serving,
      tray: serving,
      walk: serving ? ((tick >> 1) % 2) : 0,
    })
  }
  if (won) {
    for (let i = 0; i < 12; i++) {
      const t = tick + i * 17
      P(ctx, 460 + (t * 3) % 120, 100 + (t * 5) % 60, ['#ffe080', '#ff80c0', '#80e8ff', '#fff8c0'][i % 4])
    }
  }
}

function drawCharacter(ctx, x, y, tick, opts) {
  const {
    hair = '#282018',
    skin = '#e8b888',
    shirt = '#6888a8',
    apron = false,
    highlight = false,
    sit = false,
    happy = false,
    tray = false,
    arm = 'down',
    walk = 0,
  } = opts
  const legOff = walk ? 2 : 0
  if (!sit) {
    R(ctx, x + 4, y + 18 + legOff, 4, 8, '#384860')
    R(ctx, x + 10, y + 18 - legOff, 4, 8, '#384860')
    R(ctx, x + 3, y + 24, 6, 3, '#2a2830')
    R(ctx, x + 9, y + 24, 6, 3, '#2a2830')
  } else {
    R(ctx, x + 2, y + 22, 14, 6, '#485868')
  }
  R(ctx, x + 2, y + 10, 12, 10, shirt)
  if (apron) {
    R(ctx, x + 4, y + 12, 8, 9, '#f0ece4')
    R(ctx, x + 5, y + 14, 6, 1, '#d8d0c8')
  }
  if (arm === 'stir') {
    R(ctx, x + 12, y + 12, 8, 3, skin)
    R(ctx, x + 18, y + 10, 2, 6, '#909090')
  } else if (arm === 'up') {
    R(ctx, x + 12, y + 8, 3, 8, skin)
  } else if (tray) {
    R(ctx, x + 1, y + 11, 4, 3, skin)
    R(ctx, x + 11, y + 11, 4, 3, skin)
    R(ctx, x + 3, y + 9, 10, 3, '#c8a878')
    P(ctx, x + 6, y + 7, '#f0f0e8')
  } else {
    R(ctx, x + 1, y + 12, 3, 7, skin)
    R(ctx, x + 12, y + 12, 3, 7, skin)
  }
  R(ctx, x + 3, y + 2, 10, 10, skin)
  R(ctx, x + 2, y, 12, 5, hair)
  R(ctx, x + 4, y + 1, 2, 2, hair)
  R(ctx, x + 10, y + 1, 2, 2, hair)
  const eyeY = happy ? y + 5 : y + 6
  P(ctx, x + 5, eyeY, '#282018')
  P(ctx, x + 10, eyeY, '#282018')
  if (happy) {
    R(ctx, x + 6, y + 8, 5, 1, '#c07060')
  } else {
    P(ctx, x + 6, y + 8, '#a06050')
    P(ctx, x + 9, y + 8, '#a06050')
  }
  if (highlight) {
    ctx.globalAlpha = 0.15
    R(ctx, x - 4, y - 4, 24, 32, '#ffe8a0')
    ctx.globalAlpha = 1
  }
}

function drawRain(ctx, tick) {
  ctx.strokeStyle = 'rgba(180,200,220,0.45)'
  ctx.lineWidth = 1
  for (let i = 0; i < 90; i++) {
    const seed = i * 97 + 13
    const x = (seed * 17 + tick * 3) % (W + 40) - 20
    const y = (seed * 31 + tick * 5) % (H + 60) - 30
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x - 3, y + 10)
    ctx.stroke()
  }
  ctx.fillStyle = 'rgba(30,40,60,0.12)'
  ctx.fillRect(0, 0, W, H)
}

/** @param {CanvasRenderingContext2D} ctx @param {{phase?:string,progress?:number,tick?:number,rain?:boolean,closed?:boolean}} state */
export function drawCafe(ctx, state) {
  ctx.imageSmoothingEnabled = false
  const phase = state?.phase ?? 'idle'
  const progress = Math.max(0, Math.min(1, state?.progress ?? 0))
  const tick = state?.tick ?? 0
  const rain = !!state?.rain
  const closed = !!state?.closed
  const absent = !!state?.absent
  const won = phase === 'won'

  ctx.clearRect(0, 0, W, H)
  drawSky(ctx, tick, rain)
  drawSea(ctx, tick, rain)
  drawCliff(ctx)
  drawLighthouse(ctx, tick, won)
  drawDock(ctx)
  drawCafeBuilding(ctx, closed)
  drawStringLights(ctx, tick, closed)
  drawMarketStall(ctx, phase, progress, tick)
  drawPantry(ctx, phase, progress, tick)
  drawKitchen(ctx, phase, progress, tick, absent)
  drawDining(ctx, phase, progress, tick, won, absent)
  drawHarbor(ctx, tick, rain)
  if (rain) drawRain(ctx, tick)
}
