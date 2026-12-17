import {createParticlesGPU} from '../../web/2d/compute.mjs'

const W = 960
const H = 540
const N = 2000
const ARMS = 5
const ASPECT = H / W

function fract(v) {
  return v - Math.floor(v)
}

function seedGalaxy(cx, cy, salt = 1) {
  let s = (salt >>> 0) || 1
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
  const data = new Float32Array(N * 4)
  for (let i = 0; i < N; i++) {
    const dust = i % 5 !== 0
    const arm = i % ARMS
    const u = rnd()
    const r = dust
      ? 0.1 + Math.pow(u, 0.62) * 0.46
      : Math.pow(u, 1.55) * 0.22 + rnd() * 0.015
    const theta =
      (arm / ARMS) * Math.PI * 2 +
      r * 4.15 +
      (rnd() - 0.5) * (dust ? 1.05 : 0.14)
    const x = fract(cx + Math.cos(theta) * r * ASPECT)
    const y = fract(cy + Math.sin(theta) * r)
    const tx = -Math.sin(theta)
    const ty = Math.cos(theta)
    const core = Math.max(0, 1 - r / 0.28)
    const speed = dust
      ? 0.018 + rnd() * 0.045
      : 0.11 + Math.pow(core, 1.25) * 0.55 + rnd() * 0.06
    const o = i * 4
    data[o] = x
    data[o + 1] = y
    data[o + 2] = tx * speed
    data[o + 3] = ty * speed
  }
  return data
}

function fitCanvas(canvas) {
  canvas.width = W
  canvas.height = H
  Object.assign(canvas.style, {
    display: 'block',
    width: '100%',
    maxWidth: `${W}px`,
    height: 'auto',
    aspectRatio: `${W} / ${H}`,
    margin: '0 auto',
    background: '#02040c',
    touchAction: 'none',
  })
}

function ensureOverlay(canvas, text) {
  const host = canvas.parentElement || canvas.ownerDocument?.body
  if (!host) return null
  const doc = host.ownerDocument || globalThis.document
  if (doc.defaultView?.getComputedStyle(host).position === 'static') {
    host.style.position = 'relative'
  }
  let el = host.querySelector('[data-sparks-caption]')
  if (!el) {
    el = doc.createElement('div')
    el.dataset.sparksCaption = ''
    Object.assign(el.style, {
      position: 'absolute',
      left: '50%',
      bottom: '0.65rem',
      transform: 'translateX(-50%)',
      margin: '0',
      padding: '0.35rem 0.7rem',
      maxWidth: 'min(92%, 34rem)',
      textAlign: 'center',
      font:
        '600 0.78rem/1.3 "Segoe UI", system-ui, sans-serif',
      letterSpacing: '0.02em',
      color: '#e8f2ff',
      background: 'rgba(4, 8, 18, 0.72)',
      border: '1px solid rgba(180, 210, 255, 0.22)',
      borderRadius: '2px',
      pointerEvents: 'none',
      zIndex: '2',
    })
    host.appendChild(el)
  }
  el.textContent = text
  return el
}

function pointerUv(canvas, ev) {
  const rect = canvas.getBoundingClientRect()
  const w = rect.width || 1
  const h = rect.height || 1
  return [
    Math.min(1, Math.max(0, (ev.clientX - rect.left) / w)),
    Math.min(1, Math.max(0, (ev.clientY - rect.top) / h)),
  ]
}

function start(canvas = globalThis.document?.getElementById('game')) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    throw Error('Expected #game canvas')
  }

  fitCanvas(canvas)
  const caption = ensureOverlay(
    canvas,
    'Клик — новый центр · Пробел — пауза',
  )

  let ready = false
  let paused = false
  let disposed = false
  let supported = true
  let particles = null
  let raf = 0
  let last = 0
  let gen = 0
  let recovering = null

  const unsupported = () => {
    ready = false
    supported = false
    if (caption) {
      caption.textContent = 'WebGPU не поддерживается в этом браузере.'
    }
  }

  async function mount(cx, cy) {
    const g = ++gen
    if (particles) {
      particles.dispose()
      particles = null
    }
    ready = false
    const salt = ((cx * 1e6) ^ (cy * 1e3) ^ (g * 9973)) >>> 0
    let next
    try {
      next = await createParticlesGPU(canvas, seedGalaxy(cx, cy, salt))
    } catch {
      if (!disposed && g === gen) unsupported()
      return
    }
    if (disposed || g !== gen) {
      next.dispose()
      return
    }
    particles = next
    ready = true
    if (caption && caption.textContent.startsWith('WebGPU')) {
      caption.textContent = 'Клик — новый центр · Пробел — пауза'
    }
  }

  function recover() {
    if (!particles || recovering || disposed) return
    recovering = particles
      .restore()
      .catch(() => {
        if (!disposed) unsupported()
      })
      .finally(() => {
        recovering = null
      })
  }

  function frame(now) {
    if (disposed) return
    raf = requestAnimationFrame(frame)
    if (!last) last = now
    const dt = Math.min(0.05, Math.max(0, (now - last) * 0.001))
    last = now
    if (!particles || paused) return
    if (particles.lost) {
      recover()
      return
    }
    particles.step(dt)
  }

  function onPointer(ev) {
    if (disposed || !supported) return
    if (ev.button != null && ev.button !== 0) return
    const [x, y] = pointerUv(canvas, ev)
    void mount(x, y)
  }

  function onKey(ev) {
    if (disposed || ev.code !== 'Space' || ev.repeat) return
    ev.preventDefault()
    paused = !paused
    if (!paused) last = 0
  }

  const gpu = globalThis.navigator?.gpu
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    unsupported()
  } else {
    void mount(0.5, 0.5)
    raf = requestAnimationFrame(frame)
  }

  canvas.addEventListener('pointerdown', onPointer)
  globalThis.addEventListener('keydown', onKey)

  return {
    state() {
      return {ready, paused}
    },
    dispose() {
      if (disposed) return
      disposed = true
      ready = false
      gen += 1
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      canvas.removeEventListener('pointerdown', onPointer)
      globalThis.removeEventListener('keydown', onKey)
      if (particles) {
        particles.dispose()
        particles = null
      }
      caption?.remove()
    },
  }
}

const game = start()
globalThis.game = game
export {start}
