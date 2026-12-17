import test from 'node:test'
import assert from 'node:assert/strict'
import {createCommands} from './commands.mjs'
import {createCanvas} from './canvas.mjs'
import {createBoard} from './board.mjs'

test('createCommands packs nine floats without allocating per sprite', () => {
  const cmd = createCommands(2)
  assert.equal(cmd.data.length, 18)
  assert.equal(cmd.count, 0)
  const before = cmd.data
  cmd.sprite(1, 2, 3, 4, 0.1, 0.2, 0.3, 0.4, 0.5)
  assert.equal(cmd.count, 1)
  assert.strictEqual(cmd.data, before)
  assert.deepEqual(
    [...cmd.data.subarray(0, 9)],
    [1, 2, 3, 4, 0.1, 0.2, 0.3, 0.4, 0.5].map(Math.fround),
  )
  cmd.sprite(10, 20, 30, 40)
  assert.equal(cmd.count, 2)
  assert.deepEqual([...cmd.data.subarray(9, 18)], [10, 20, 30, 40, 0, 0, 1, 1, 1])
  assert.throws(() => cmd.sprite(0, 0, 1, 1), /full/)
  cmd.reset()
  assert.equal(cmd.count, 0)
  cmd.sprite(0, 0, 1, 1)
  assert.equal(cmd.count, 1)
  assert.throws(() => createCommands(0), RangeError)
  assert.throws(() => createCommands(1.5), RangeError)
})

test('createCanvas draws nearest source-over sprites and clears transparently', () => {
  const calls = []
  const atlas = {width: 100, height: 50}
  const canvas = {
    width: 64,
    height: 32,
    getContext(type) {
      assert.equal(type, '2d')
      return {
        imageSmoothingEnabled: true,
        globalAlpha: 1,
        setTransform(...args) {
          calls.push(['setTransform', ...args])
        },
        clearRect(...args) {
          calls.push(['clearRect', ...args])
        },
        drawImage(...args) {
          calls.push(['drawImage', ...args])
        },
      }
    },
  }
  const renderer = createCanvas(canvas, atlas)
  const cmd = createCommands(4)
  cmd.sprite(2, 4, 8, 16, 0.1, 0.2, 0.3, 0.4, 0.75)
  cmd.sprite(0, 0, 1, 1, 0, 0, 1, 1, 0)
  renderer.draw(cmd)
  assert.equal(calls[0][0], 'setTransform')
  assert.deepEqual(calls[1], ['clearRect', 0, 0, 64, 32])
  const draw = calls[2]
  assert.equal(draw[0], 'drawImage')
  assert.equal(draw[1], atlas)
  // UV→pixel rect uses Float32 storage; compare via fround rather than decimal literals.
  assert.deepEqual(draw.slice(2, 6), [
    Math.fround(0.1) * 100,
    Math.fround(0.2) * 50,
    Math.fround(0.3) * 100,
    Math.fround(0.4) * 50,
  ])
  assert.deepEqual(draw.slice(6), [2, 4, 8, 16])
  assert.equal(calls.length, 3)
  renderer.dispose()
  assert.throws(() => renderer.draw(cmd), /disposed/)
  assert.throws(() => createCanvas({}, atlas), /canvas/)
  assert.throws(() => createCanvas(canvas, {}), /atlas/)
})

test('createBoard is deterministic from seed and actions feed commands', () => {
  const a = createBoard(42)
  const b = createBoard(42)
  assert.equal(a.size, 8)
  assert.deepEqual([...a.tiles], [...b.tiles])
  assert.deepEqual([...a.pieces], [...b.pieces])
  assert.notDeepEqual([...a.tiles], [...createBoard(43).tiles])

  const from = [...a.pieces].findIndex(v => v)
  assert.ok(from >= 0)
  const to = [...a.pieces].findIndex((v, i) => !v && i !== from)
  assert.ok(a.apply({type: 'select', index: from}))
  assert.equal(a.selected, from)
  assert.ok(a.apply({type: 'move', from, to}))
  assert.equal(a.pieces[from], 0)
  assert.ok(a.pieces[to] > 0)
  assert.equal(a.selected, to)

  const cmd = createCommands(256)
  const n = a.compose(cmd, {x: 10, y: 20, cell: 16})
  assert.equal(n, cmd.count)
  assert.ok(cmd.count >= 64)
  assert.equal(cmd.data[0], 10)
  assert.equal(cmd.data[1], 20)
  assert.equal(cmd.data[2], 16)
  const again = createCommands(256)
  a.compose(again, {x: 10, y: 20, cell: 16})
  assert.deepEqual([...again.data.subarray(0, again.count * 9)], [...cmd.data.subarray(0, cmd.count * 9)])
  assert.throws(() => a.apply({type: 'select', index: 99}), RangeError)
  assert.throws(() => a.apply({type: 'noop'}), /Unknown action/)
})

test('createBoard keeps tile and piece indices in range across signed seeds', () => {
  for (const seed of [1, 42, -1, 0x80000000, 0xffffffff, 2147483647]) {
    const board = createBoard(seed)
    for (const t of board.tiles) assert.ok(t >= 0 && t <= 3)
    for (const p of board.pieces) assert.ok(p >= 0 && p <= 3)
  }
})

test('createBoard rejects fractional and missing click indices', () => {
  const board = createBoard(7)
  assert.throws(() => board.apply({type: 'select'}), TypeError)
  assert.throws(() => board.apply({type: 'select', index: 1.5}), TypeError)
  assert.throws(() => board.apply({type: 'select', index: '0'}), TypeError)
  assert.throws(() => board.apply({type: 'select', index: NaN}), TypeError)
  assert.throws(() => board.apply({type: 'move', from: 0}), TypeError)
  assert.throws(() => board.apply({type: 'move', to: 1}), TypeError)
  assert.throws(() => board.apply({type: 'move', from: 0.5, to: 1}), TypeError)
  assert.throws(() => board.apply({type: 'move', from: 0, to: 1.25}), TypeError)
  assert.equal(board.selected, -1)
})
