import assert from 'node:assert/strict'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
import {importSpine2d} from '../tools/spine2d.mjs'

const out = process.argv[2]
if (!out) throw new Error('Expected output directory as process.argv[2]')
await mkdir(out, {recursive: true})

// Tiny original two-bone crane (boom → jib) as Spine JSON — no external assets.
const fixture = {
  bones: [
    {name: 'boom', x: 28, y: 58, rotation: -18, length: 52},
    {name: 'jib', parent: 'boom', x: 52, y: 0, rotation: 36, length: 44},
  ],
  slots: [{name: 'hook', bone: 'jib', attachment: 'grab'}],
  skins: [{name: 'default', attachments: {hook: {grab: {x: 44, y: 0}}}}],
  animations: {
    reach: {
      bones: {
        boom: {
          rotate: [
            {time: 0, angle: 0},
            {time: 0.5, angle: -18},
            {time: 1, angle: -32},
          ],
        },
        jib: {
          rotate: [
            {time: 0, angle: 0},
            {time: 0.5, angle: 22},
            {time: 1, angle: 40},
          ],
        },
      },
    },
  },
}

const asset = importSpine2d(fixture)
const clip = asset.clips.reach
const times = clip.keys.map((k) => k.time)
assert.equal(times.length, 3)

const browser = await chromium.launch({channel: 'chrome'})
try {
  const page = await browser.newPage()
  await page.route('**/*', async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1)
    if (!file)
      return route.fulfill({
        contentType: 'text/html',
        body: '<canvas width="128" height="96"></canvas>',
      })
    if (!['rig', 'rig-limits'].includes(file)) return route.abort()
    await route.fulfill({
      contentType: 'text/javascript',
      body: await readFile('web/2d/' + file + '.mjs'),
    })
  })
  await page.goto('http://127.0.0.1/')

  const result = await page.evaluate(
    async ({bones, slots, keys, lengths}) => {
      const {createRig} = await import('/rig')
      const {constrainPose, drawSkin} = await import('/rig-limits')

      const W = 128,
        H = 96,
        half = 5
      const tex = document.createElement('canvas')
      tex.width = tex.height = 32
      const t = tex.getContext('2d')
      t.fillStyle = '#c48a2a'
      t.fillRect(0, 0, 16, 32)
      t.fillStyle = '#e0b040'
      t.fillRect(16, 0, 16, 32)

      const L1 = lengths.boom,
        L2 = lengths.jib
      const influences = [
        [{bone: 'boom', x: 0, y: -half, weight: 1}],
        [{bone: 'boom', x: 0, y: half, weight: 1}],
        [
          {bone: 'boom', x: L1, y: -half, weight: 0.55},
          {bone: 'jib', x: 0, y: -half, weight: 0.45},
        ],
        [
          {bone: 'boom', x: L1, y: half, weight: 0.55},
          {bone: 'jib', x: 0, y: half, weight: 0.45},
        ],
        [{bone: 'jib', x: 0, y: -half, weight: 1}],
        [{bone: 'jib', x: 0, y: half, weight: 1}],
        [{bone: 'jib', x: L2, y: -half, weight: 1}],
        [{bone: 'jib', x: L2, y: half, weight: 1}],
      ]
      const uv = [
        {x: 0, y: 0},
        {x: 0, y: 1},
        {x: 0.5, y: 0},
        {x: 0.5, y: 1},
        {x: 0.5, y: 0},
        {x: 0.5, y: 1},
        {x: 1, y: 0},
        {x: 1, y: 1},
      ]
      const triangles = [0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6]
      const limits = {boom: [-0.78, 0.05], jib: [-0.1, 1.2]}
      const hook = slots.find((s) => s.id === 'hook')
      const cargo = {x: 108, y: 72, w: 14, h: 12}

      function flatToPose(values) {
        const pose = {}
        for (const [k, v] of Object.entries(values)) {
          const i = k.indexOf('.')
          const id = i < 0 ? k : k.slice(0, i)
          const prop = i < 0 ? 'angle' : k.slice(i + 1)
          pose[id] = {...(pose[id] || {}), [prop]: v}
        }
        return pose
      }

      function paintScene(ctx) {
        ctx.fillStyle = '#8ec8e8'
        ctx.fillRect(0, 0, W, H)
        ctx.fillStyle = '#2a6fa8'
        ctx.fillRect(0, 70, W, 26)
        ctx.fillStyle = '#1e4f78'
        ctx.fillRect(0, 70, W, 3)
        ctx.fillStyle = '#6a4a28'
        ctx.fillRect(cargo.x, cargo.y, cargo.w, cargo.h)
        ctx.fillStyle = '#4a3218'
        ctx.fillRect(cargo.x + 2, cargo.y + 2, cargo.w - 4, 3)
        ctx.fillStyle = '#555'
        ctx.fillRect(22, 54, 12, 18)
      }

      const frames = []
      for (const key of keys) {
        const rig = createRig(bones.map((b) => ({...b})))
        const pose = constrainPose(flatToPose(key.values), limits)
        for (const [id, patch] of Object.entries(pose)) {
          if (patch && typeof patch === 'object') rig.set(id, patch)
          else if (typeof patch === 'number') rig.set(id, {angle: patch})
        }
        const boom = rig.joint('boom')
        const jib = rig.joint('jib')
        const lenBoom = Math.hypot(boom.endX - boom.x, boom.endY - boom.y)
        const lenJib = Math.hypot(jib.endX - jib.x, jib.endY - jib.y)
        const attach = rig.attach(hook.bone, hook.x, hook.y)
        const points = rig.skin(influences)

        const canvas = document.querySelector('canvas')
        const ctx = canvas.getContext('2d')
        ctx.clearRect(0, 0, W, H)
        paintScene(ctx)
        drawSkin(ctx, tex, points, uv, triangles)
        ctx.fillStyle = '#222'
        ctx.beginPath()
        ctx.arc(attach.x, attach.y, 2.5, 0, Math.PI * 2)
        ctx.fill()

        const pixels = ctx.getImageData(0, 0, W, H).data
        let opaque = 0,
          water = 0,
          arm = 0
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] < 8) continue
          opaque++
          const idx = i >> 2,
            y = (idx / W) | 0
          if (y >= 70 && pixels[i + 2] > pixels[i] + 20) water++
          if (pixels[i] > 140 && pixels[i + 1] > 90 && pixels[i + 1] < 200 && pixels[i + 2] < 100)
            arm++
        }
        frames.push({
          time: key.time,
          attach,
          lenBoom,
          lenJib,
          opaque,
          water,
          arm,
          png: canvas.toDataURL('image/png').slice('data:image/png;base64,'.length),
          sample: Array.from(ctx.getImageData(40, 40, 24, 24).data),
        })
      }
      return frames
    },
    {
      bones: asset.bones,
      slots: asset.slots,
      keys: clip.keys,
      lengths: {boom: asset.bones[0].length, jib: asset.bones[1].length},
    },
  )

  assert.equal(result.length, 3)
  for (let i = 0; i < 3; i++) {
    const f = result[i]
    assert.ok(Math.abs(f.lenBoom - asset.bones[0].length) < 1e-6, `boom length ${f.lenBoom}`)
    assert.ok(Math.abs(f.lenJib - asset.bones[1].length) < 1e-6, `jib length ${f.lenJib}`)
    assert.ok(f.opaque > 200, `opaque ${f.opaque}`)
    assert.ok(f.water > 50, `water ${f.water}`)
    assert.ok(f.arm > 20, `arm ${f.arm}`)
    await writeFile(join(out, `pose-${i}.png`), Buffer.from(f.png, 'base64'))
  }

  const a = result[0],
    b = result[2]
  const attachDelta = Math.hypot(b.attach.x - a.attach.x, b.attach.y - a.attach.y)
  let pixelDelta = 0
  for (let i = 0; i < a.sample.length; i++) pixelDelta += Math.abs(a.sample[i] - b.sample[i])
  assert.ok(attachDelta > 4, `attachDelta ${attachDelta}`)
  assert.ok(pixelDelta > 0, `pixelDelta ${pixelDelta}`)

  console.log(
    JSON.stringify({
      times: result.map((f) => f.time),
      attach: result.map((f) => [+f.attach.x.toFixed(2), +f.attach.y.toFixed(2)]),
      attachDelta,
      pixelDelta,
      lengths: [result[0].lenBoom, result[0].lenJib],
    }),
  )
} finally {
  await browser.close()
}
