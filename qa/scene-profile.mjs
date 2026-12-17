// JS expandScene + createInstance world points vs Rust scene::Scene (stdin JSON).
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createScene} from '../web/2d/scene.mjs'
import {expandScene} from '../web/2d/scene-doc.mjs'
import {createInstance} from '../web/2d/instance.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const EPS = 1e-5

const DOC = {
  version: 1,
  prefabs: {
    arm: {
      x: 3,
      y: 4,
      rotation: Math.PI / 2,
      scaleX: 1,
      scaleY: 3,
      opacity: 0.4,
      children: [{id: 'tip', x: 2, y: 5, visible: false}],
    },
    marker: {x: 1, scaleX: 2, scaleY: 0.5, opacity: 0.5},
  },
  nodes: [
    {
      id: 'p',
      x: 10,
      y: 20,
      scaleX: 2,
      scaleY: 0.5,
      opacity: 0.5,
      children: [{id: 'c', prefab: 'arm'}],
    },
    {id: 'a', prefab: 'marker', x: 100, y: 0},
    {id: 'b', prefab: 'marker', x: -50, y: 10, opacity: 0.8},
  ],
}

function near(a, b, label) {
  assert.ok(Math.abs(a - b) <= EPS, `${label}: ${a} !≈ ${b}`)
}

function composed(node, scene) {
  let visible = true
  let opacity = 1
  for (let n = node; n && n !== scene.root; n = n.parent) {
    const data = n.data
    if (data?.visible === false) visible = false
    opacity *= data?.opacity ?? 1
  }
  return {visible, opacity}
}

function jsWorld(node, scene) {
  const w = node.world()
  const cos = Math.cos(w.rotation)
  const sin = Math.sin(w.rotation)
  const a = cos * w.scaleX
  const b = sin * w.scaleX
  const c = -sin * w.scaleY
  const d = cos * w.scaleY
  const {visible, opacity} = composed(node, scene)
  return {
    path: node.data.path,
    a,
    b,
    c,
    d,
    tx: w.x,
    ty: w.y,
    visible,
    opacity,
    px: a * 1 + c * 2 + w.x,
    py: b * 1 + d * 2 + w.y,
  }
}

const records = expandScene(DOC)
const scene = createScene()
const inst = createInstance(scene, records)

const js = records.map((rec) => {
  const node = inst.find(rec.path)
  assert.ok(node, rec.path)
  return jsWorld(node, scene)
})

const rustRaw = execFileSync(
  'cargo',
  ['run', '--offline', '-q', '-p', 'mauri-2d', '--example', 'scene-check'],
  {cwd: root, input: JSON.stringify(records), encoding: 'utf8'},
)
const rust = JSON.parse(rustRaw)
assert.equal(rust.length, js.length)

for (let i = 0; i < js.length; i++) {
  const j = js[i]
  const r = rust[i]
  assert.equal(r.path, j.path)
  assert.equal(r.visible, j.visible)
  for (const key of ['a', 'b', 'c', 'd', 'tx', 'ty', 'opacity', 'px', 'py']) {
    near(r[key], j[key], `${j.path}.${key}`)
  }
}

const tip = js.find((n) => n.path === 'p/c/tip')
assert.equal(tip.visible, false)
near(tip.opacity, 0.2, 'tip.opacity')
near(tip.tx, -14, 'tip.tx')
near(tip.ty, 23, 'tip.ty')

const a = inst.find('a')
const b = inst.find('b')
const bWorld = b.world()
a.set({x: 999})
assert.equal(b.world().x, bWorld.x)
assert.equal(b.world().y, bWorld.y)
near(jsWorld(a, scene).tx, 999, 'a.moved')

inst.dispose()
scene.destroy()
console.log('scene-profile', js.length, 'nodes OK')
