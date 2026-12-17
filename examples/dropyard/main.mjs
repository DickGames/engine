import {createPhysics} from '../../web/2d/rapier.mjs'
import {createCharacter} from '../../web/2d/character.mjs'
import bytes from './physics.wasm'

const W = 640
const H = 360
const STEP = 1 / 60
const GRAV = 560
const PLAYER_W = 18
const PLAYER_H = 26
const RUN = 150

const PAL = {
  sky: '#142830',
  water: '#0a2838',
  dock: '#3a4248',
  dockHi: '#5a646c',
  crane: '#d4a030',
  craneDark: '#8a6018',
  hazard: '#e87830',
  player: '#58a0d8',
  debug: '#6fe8a0',
  sensor: '#f0c040',
  ink: '#0a1014',
}

function centerTopLeft(cx, cy, width, height) {
  return {x: cx - width * 0.5, y: cy - height * 0.5, w: width, h: height}
}

function spawn(phys) {
  const b = {}
  b.floor = phys.add({kind: 'fixed', x: W * 0.5, y: H - 14, width: W + 40, height: 28})
  b.wall = phys.add({kind: 'fixed', x: 22, y: H * 0.55, width: 28, height: H})
  b.mast = phys.add({kind: 'fixed', x: 56, y: 118, width: 18, height: 200})
  b.boom = phys.add({kind: 'fixed', x: 155, y: 72, width: 210, height: 12})
  b.peg = phys.add({kind: 'fixed', x: 236, y: 78, radius: 5})
  b.pivot = phys.add({kind: 'fixed', x: 236, y: 78, radius: 3, sensor: true})
  b.bob = phys.add({kind: 'dynamic', x: 236, y: 168, radius: 13})
  phys.joint(b.pivot, b.bob, 0, 0, 0, -90)
  b.platform = phys.add({kind: 'dynamic', x: 430, y: 322, width: 148, height: 14})
  b.crateA = phys.add({kind: 'dynamic', x: 392, y: 296, width: 30, height: 30})
  b.crateB = phys.add({kind: 'dynamic', x: 430, y: 296, width: 30, height: 30})
  b.crateC = phys.add({kind: 'dynamic', x: 468, y: 296, width: 30, height: 30})
  b.sensor = phys.add({
    kind: 'fixed',
    x: 236,
    y: 248,
    width: 88,
    height: 52,
    sensor: true,
  })
  phys.impulse(b.bob, 85, 12)

  const solids = [
    {key: 'floor', id: b.floor, w: W + 40, h: 28, dynamic: false},
    {key: 'wall', id: b.wall, w: 28, h: H, dynamic: false},
    {key: 'mast', id: b.mast, w: 18, h: 200, dynamic: false},
    {key: 'boom', id: b.boom, w: 210, h: 12, dynamic: false},
    {key: 'platform', id: b.platform, w: 148, h: 14, dynamic: true},
    {key: 'crateA', id: b.crateA, w: 30, h: 30, dynamic: true},
    {key: 'crateB', id: b.crateB, w: 30, h: 30, dynamic: true},
    {key: 'crateC', id: b.crateC, w: 30, h: 30, dynamic: true},
  ]
  return {bodies: b, solids}
}

function impulseTargets(ids) {
  return [ids.crateA, ids.crateB, ids.crateC, ids.bob, ids.platform]
}

async function start(canvas = document.getElementById('game')) {
  if (!canvas?.getContext) throw Error('Expected #game canvas')

  const hud = document.getElementById('hud')
  const ctx = canvas.getContext('2d')
  let disposed = false
  let frame = 0
  let acc = 0
  let last = 0
  let ticks = 0
  let impulses = 0
  let lastContacts = []
  let lastSensors = []
  let prevPos = new Map()
  let grounded = false
  let px = 430
  let py = 322 - 7 - PLAYER_H
  let fallV = 0
  let keys = new Set()
  let phys = await createPhysics(bytes, {gravity: GRAV})
  let {bodies: ids, solids} = spawn(phys)
  let player = createCharacter({x: px, y: py, width: PLAYER_W, height: PLAYER_H})
  let resetting = false

  async function resetWorld() {
    if (resetting) return
    if(disposed)return
    resetting = true
    try {
      const next=await createPhysics(bytes,{gravity:GRAV})
      if(disposed){ next.dispose(); return }
      const setup=spawn(next)
      phys.dispose()
      phys=next
      keys.clear()
      last=0
      acc=0
      prevPos = new Map()
      ticks = 0
      impulses = 0
      lastContacts = []
      lastSensors = []
      fallV = 0
      ids=setup.bodies
      solids=setup.solids
      px = 430
      py = 322 - 7 - PLAYER_H
      player = createCharacter({x: px, y: py, width: PLAYER_W, height: PLAYER_H})
      grounded = false
    } finally { resetting=false }
  }

  function surfacesFromPhysics() {
    const out = []
    for (const s of solids) {
      const pos = phys.position(s.id)
      const cx = pos[0]
      const cy = pos[1]
      const prev = prevPos.get(s.id)
      const tl = centerTopLeft(cx, cy, s.w, s.h)
      out.push({
        id: s.key,
        x: tl.x,
        y: tl.y,
        w: s.w,
        h: s.h,
        dx: prev ? cx - prev[0] : 0,
        dy: prev ? cy - prev[1] : 0,
      })
      prevPos.set(s.id, [cx, cy])
    }
    return out
  }

  function simStep(dt) {
    if (resetting || !phys) return
    for (const s of solids) {
      if (!prevPos.has(s.id)) prevPos.set(s.id, phys.position(s.id))
    }
    phys.step(dt)
    const surfaces = surfacesFromPhysics()
    const dx = (keys.has('ArrowLeft') || keys.has('KeyA') ? -1 : 0) +
      (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0)
    const moveX = dx * RUN * dt
    let moveY = 0
    if (!grounded) {
      fallV += GRAV * dt
      moveY = fallV * dt
    } else fallV = 0
    const pose = player.move(moveX, moveY, surfaces)
    px = pose.x
    py = pose.y
    grounded = pose.grounded
    if (grounded) fallV = 0
    lastContacts = phys.contacts()
    lastSensors = phys.sensors()
    ticks++
  }

  function kick() {
    if(resetting||disposed)return
    for (const id of impulseTargets(ids)) {
      phys.impulse(id, ((id*13+impulses*7)%41-20)*5000, -220000)
    }
    impulses++
  }

  function drawBackdrop() {
    const g = ctx.createLinearGradient(0, 0, 0, H)
    g.addColorStop(0, PAL.sky)
    g.addColorStop(0.55, '#183038')
    g.addColorStop(1, PAL.water)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = 'rgba(40, 100, 120, 0.25)'
    for (let x = 0; x < W; x += 48) {
      ctx.fillRect(x + 8, H - 58 + ((x / 48) % 2) * 6, 32, 3)
    }
    ctx.fillStyle = PAL.dock
    ctx.fillRect(0, H - 28, W, 28)
    ctx.fillStyle = PAL.dockHi
    ctx.fillRect(0, H - 28, W, 3)
    ctx.strokeStyle = PAL.craneDark
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(56, H - 28)
    ctx.lineTo(56, 28)
    ctx.lineTo(260, 72)
    ctx.stroke()
    ctx.strokeStyle = PAL.crane
    ctx.lineWidth = 4
    ctx.beginPath()
    ctx.moveTo(52, 72)
    ctx.lineTo(262, 72)
    ctx.stroke()
    ctx.fillStyle = PAL.hazard
    ctx.beginPath()
    ctx.arc(236, 78, 4, 0, Math.PI * 2)
    ctx.fill()
  }

  function drawScene() {
    drawBackdrop()
    const dbg = phys.debug()
    for (const b of dbg) {
      ctx.save()
      ctx.translate(b.x, b.y)
      ctx.rotate(b.angle)
      if (b.sensor) {
        ctx.strokeStyle = PAL.sensor
        ctx.setLineDash([4, 4])
        ctx.lineWidth = 1.5
      } else {
        ctx.strokeStyle = PAL.debug
        ctx.setLineDash([])
        ctx.lineWidth = 1
      }
      if (b.radius > 0) {
        ctx.beginPath()
        ctx.arc(0, 0, b.radius, 0, Math.PI * 2)
        ctx.stroke()
      } else {
        ctx.strokeRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height)
      }
      ctx.restore()
    }
    ctx.setLineDash([])
    ctx.fillStyle = PAL.player
    ctx.fillRect(px, py, PLAYER_W, PLAYER_H)
    ctx.fillStyle = '#9ec8f0'
    ctx.fillRect(px + 4, py + 5, 4, 4)
    ctx.font = '600 11px system-ui, sans-serif'
    ctx.fillStyle = 'rgba(220, 232, 238, 0.92)'
    ctx.fillText('штырь', 218, 64)
    ctx.fillText('маятник', 252, 168)
    ctx.fillText('датчик', 198, 240)
    ctx.fillText('платформа', 388, 308)
    ctx.fillStyle = 'rgba(140, 168, 180, 0.85)'
    ctx.font = '10px system-ui, sans-serif'
    ctx.fillText(`тик ${ticks}`, 8, 16)
    ctx.fillText(`контакты ${lastContacts.length}`, 8, 30)
    ctx.fillText(`датчики ${lastSensors.length}`, 8, 44)
    ctx.fillText(`толчки ${impulses}`, 8, 58)
    if (hud) {
      hud.textContent =
        `тик ${ticks} · контакты ${lastContacts.length} · сенсоры ${lastSensors.length} · толчки ${impulses}`
    }
  }

  function loop(now) {
    if (disposed) return
    if (!last) last = now
    acc += Math.min(0.05, (now - last) / 1000)
    last = now
    while (acc >= STEP) {
      acc -= STEP
      simStep(STEP)
    }
    drawScene()
    frame = requestAnimationFrame(loop)
  }

  function onKey(e, down) {
    if (e.code === 'KeyR' && down && !e.repeat) {
      e.preventDefault()
      resetWorld()
      return
    }
    if (e.code === 'Space' && down && !e.repeat) {
      e.preventDefault()
      kick()
      return
    }
    if (['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD'].includes(e.code)) {
      e.preventDefault()
      if (down) keys.add(e.code)
      else keys.delete(e.code)
    }
  }

  function pointerKick(ev) {
    kick()
    canvas.focus({preventScroll: true})
    ev.preventDefault()
  }

  const ac = new AbortController()
  const sig = {signal: ac.signal}
  window.addEventListener('keydown', e => onKey(e, true), sig)
  window.addEventListener('keyup', e => onKey(e, false), sig)
  canvas.addEventListener('pointerdown', pointerKick, sig)

  frame = requestAnimationFrame(loop)
  canvas.focus({preventScroll: true})

  const game = {
    state() {
      return {
        ticks,
        contacts: lastContacts,
        sensors: lastSensors,
        bodies: phys.debug(),
        x: px,
        y: py,
        impulses,
        grounded,
        keys: [...keys],
      }
    },
    async restart() {
      await resetWorld()
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      ac.abort()
      phys?.dispose()
      phys = null
    },
  }
  globalThis.game = game
  return game
}

start().catch(err => {
  console.error(err)
  const hud = document.getElementById('hud')
  if (hud) hud.textContent = 'Ошибка загрузки WASM'
})