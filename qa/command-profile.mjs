// JS/Rust AdvancedFrame byte parity vs web/2d/frame.mjs (little-endian f32).
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createFrame} from '../web/2d/frame.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

const frame = createFrame(8)
frame.sprite(1, 2, 3, 4, {
  u: 0.1,
  v: 0.2,
  uw: 0.3,
  vh: 0.4,
  opacity: 0.5,
  pivotX: 0.25,
  pivotY: 0.75,
  rotation: 1.5,
  r: 0.2,
  g: 0.4,
  b: 0.6,
})
frame.sprite(10, 20, 30, 40)
frame.sprite(0, 0, 8, 8, {u: 0.1, v: 0.2, uw: 0.3, vh: 0.4, flipX: true})
frame.sprite(0, 0, 8, 8, {u: 0.1, v: 0.2, uw: 0.3, vh: 0.4, flipY: true})
frame.sprite(0, 0, 8, 8, {
  u: 0.1,
  v: 0.2,
  uw: 0.3,
  vh: 0.4,
  flipX: true,
  flipY: true,
})
frame.sprite(4, 4, 16, 16, {
  page: 1,
  flipX: true,
  opacity: 0.5,
  clip: [6, 4, 12, 12],
})
frame.sprite(12, 12, 16, 16, {
  pivotX: 0.5,
  pivotY: 0.5,
  rotation: Math.PI / 2,
  g: 0.5,
  flipY: true,
})
frame.sprite(0, 0, 2, 2, {filter: 'linear'})

const js = Buffer.from(
  frame.data.buffer,
  frame.data.byteOffset,
  frame.count * 16 * 4,
)
const rust = execFileSync(
  'cargo',
  ['run', '--offline', '-q', '-p', 'mauri-2d', '--example', 'frame-check'],
  {cwd: root},
)
assert.deepEqual(rust, js)
console.log('command-profile', js.length, 'bytes OK')
