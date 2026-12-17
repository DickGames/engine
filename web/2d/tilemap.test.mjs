import test from 'node:test'
import assert from 'node:assert/strict'
import {createTilemap, importTiled} from './tilemap.mjs'
import islands from '../../examples/breakwater/islands.tilemap.json' with {type: 'json'}

const REEFS = [9, 10, 18, 26, 29, 38, 45, 51, 53]

function map(opts = {}) {
  const {
    width = 4,
    height = 4,
    tileWidth = 16,
    tileHeight = 16,
    chunkSize = 2,
    orientation = 'orthogonal',
    layers,
    tiles,
    objects,
    chunkWidth,
    chunkHeight,
  } = opts
  return createTilemap({
    width,
    height,
    tileWidth,
    tileHeight,
    chunkSize,
    chunkWidth,
    chunkHeight,
    orientation,
    layers: layers ?? [{name: 'ground', data: new Array(width * height).fill(0)}],
    tiles: tiles ?? {
      0: {cost: 1},
      1: {solid: true, cost: Infinity},
      2: {
        animation: [
          {tileId: 2, duration: 100},
          {tileId: 3, duration: 100},
        ],
      },
      3: {cost: 2},
    },
    objects,
  })
}

test('get/set and getAt/setAt update cells and revision', () => {
  const m = map()
  assert.equal(m.get('ground', 0), 0)
  assert.equal(m.revision, 0)
  assert.equal(m.set('ground', 5, 1), true)
  assert.equal(m.get('ground', 5), 1)
  assert.equal(m.revision, 1)
  assert.equal(m.set('ground', 5, 1), false)
  assert.equal(m.revision, 1)
  assert.equal(m.setAt('ground', 1, 2, 2), true)
  assert.equal(m.getAt('ground', 1, 2), 2)
  assert.equal(m.index(1, 2), 9)
  assert.deepEqual(m.coords(9), {col: 1, row: 2})
  assert.throws(() => m.get('missing', 0), RangeError)
  assert.throws(() => m.set('ground', 99, 1), RangeError)
  assert.throws(() => m.set('ground', 0, 1.5), TypeError)
  assert.throws(() => m.getAt('ground', -1, 0), RangeError)
})

test('layers expose typed data; fill and multi-layer queries', () => {
  const m = map({
    layers: [
      {name: 'ground', data: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]},
      {name: 'block', type: 'collision', data: new Array(16).fill(0)},
      {name: 'path', type: 'cost', data: new Array(16).fill(0), dtype: 'float32'},
    ],
  })
  assert.equal(m.hasLayer('ground'), true)
  assert.equal(m.layers.length, 3)
  assert.equal(m.layer('ground').dtype, 'Uint32Array')
  assert.equal(m.layer('block').dtype, 'Uint8Array')
  assert.equal(m.layer('path').dtype, 'Float32Array')
  assert.ok(m.layer('ground').data instanceof Uint32Array)
  assert.equal(m.isSolid(1), true)
  assert.equal(m.cost(0), 1)
  m.set('path', 2, 4)
  assert.equal(m.cost(2), 4)
  m.set('block', 3, 1)
  assert.equal(m.isSolidAt(3, 0), true)
  assert.equal(m.costAt(3, 0), Infinity)
  assert.equal(m.fill('ground', 2), 16)
  assert.equal(m.get('ground', 0), 2)
  assert.equal(m.get('ground', 1), 2)
  const cell = m.cell(1)
  assert.equal(cell.inBounds, true)
  assert.equal(cell.layers.ground, 2)
  assert.equal(cell.solid, false)
})

test('chunks track dirty regions across set and consume', () => {
  const m = map({chunkSize: 2})
  assert.equal(m.chunksX, 2)
  assert.equal(m.chunksY, 2)
  assert.equal(m.chunkCount, 4)
  assert.deepEqual(m.changedChunks(), [])
  m.setAt('ground', 0, 0, 1)
  m.setAt('ground', 3, 3, 1)
  const dirty = m.changedChunks()
  assert.equal(dirty.length, 2)
  assert.equal(m.isChunkDirty(0, 0), true)
  assert.equal(m.isChunkDirty(1, 1), true)
  assert.equal(m.isChunkDirty(1, 0), false)
  const a = m.chunkAt(0, 0)
  assert.deepEqual(
    {cx: a.cx, cy: a.cy, x: a.x, y: a.y, width: a.width, height: a.height},
    {cx: 0, cy: 0, x: 0, y: 0, width: 2, height: 2},
  )
  const consumed = m.consumeChangedChunks()
  assert.equal(consumed.length, 2)
  assert.deepEqual(m.changedChunks(), [])
  m.set('ground', 5, 1)
  assert.equal(m.clearChangedChunks(), 1)
  m.markAllChunksDirty()
  assert.equal(m.changedChunks().length, 4)
})

test('animation resolveTile and renderVisible callbacks', () => {
  const m = map()
  m.setAt('ground', 1, 1, 2)
  m.setTime(0)
  let r = m.resolveTile(2)
  assert.equal(r.animated, true)
  assert.equal(r.resolvedId, 2)
  assert.equal(r.frameIndex, 0)
  m.setTime(100)
  r = m.resolveTile(2)
  assert.equal(r.resolvedId, 3)
  assert.equal(r.frameIndex, 1)
  m.step(100)
  assert.equal(m.resolveTile(2).resolvedId, 2)

  const drawn = []
  const count = m.renderVisible({x: 0, y: 0, width: 64, height: 64}, entry => {
    drawn.push(entry)
  }, {time: 150, skipEmpty: true})
  assert.equal(count, 16)
  assert.equal(drawn.length, 16)
  assert.equal(drawn[5].layer, 'ground')
  assert.equal(drawn[5].col, 1)
  assert.equal(drawn[5].row, 1)
  assert.equal(drawn[5].tileId, 2)
  assert.equal(drawn[5].resolvedId, 3)
  assert.equal(drawn[5].frameIndex, 1)
  assert.equal(drawn[5].x, 16)
  assert.equal(drawn[5].y, 16)

  const none = m.renderVisible({x: 0, y: 0, width: 0, height: 16}, () => {
    assert.fail('empty viewport')
  })
  assert.equal(none, 0)
})

test('isometric cellToWorld and worldToCell roundtrip at centers', () => {
  const m = map({orientation: 'isometric', tileWidth: 32, tileHeight: 16})
  assert.equal(m.orientation, 'isometric')
  for (const [col, row] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [2, 1],
    [3, 3],
  ]) {
    const world = m.cellToWorld(col, row)
    const back = m.worldToCell(world.centerX, world.centerY)
    assert.deepEqual(back, {col, row}, `center of (${col},${row})`)
    const q = m.queryPoint(world.centerX, world.centerY)
    assert.equal(q.inBounds, true)
    assert.equal(q.col, col)
    assert.equal(q.row, row)
  }
  const origin = m.cellToWorld(0, 0)
  assert.equal(origin.x, 0)
  assert.equal(origin.y, 0)
  assert.equal(origin.centerX, 16)
  assert.equal(origin.centerY, 8)
})

test('importTiled maps properties and reports unsupported diagnostics', () => {
  const tiled = {
    type: 'map',
    orientation: 'orthogonal',
    width: 2,
    height: 2,
    tilewidth: 8,
    tileheight: 8,
    staggeraxis: 'y',
    properties: [{name: 'biome', type: 'string', value: 'reef'}],
    tilesets: [
      {
        firstgid: 1,
        name: 'atlas',
        tilewidth: 8,
        tileheight: 8,
        tilecount: 2,
        columns: 2,
        image: 'a.png',
        imagewidth: 16,
        imageheight: 8,
        wangsets: [],
        tiles: [
          {
            id: 0,
            properties: [
              {name: 'solid', type: 'bool', value: true},
              {name: 'cost', type: 'float', value: 3},
            ],
          },
          {
            id: 1,
            animation: [
              {tileid: 1, duration: 50},
              {tileid: 0, duration: 50},
            ],
            properties: [{name: 'kind', type: 'string', value: 'wave'}],
          },
        ],
      },
      {firstgid: 10, source: 'external.tsx'},
    ],
    layers: [
      {
        type: 'tilelayer',
        name: 'sea',
        width: 2,
        height: 2,
        data: [1, 2, 0, 1],
        properties: [{name: 'depth', type: 'int', value: 4}],
        tintcolor: '#ff00ff',
      },
      {
        type: 'objectgroup',
        name: 'spawns',
        objects: [
          {
            id: 1,
            name: 'boat',
            type: 'spawn',
            x: 4,
            y: 4,
            width: 8,
            height: 8,
            properties: [{name: 'team', type: 'string', value: 'player'}],
          },
        ],
      },
      {type: 'imagelayer', name: 'bg'},
    ],
  }

  const failed = importTiled(tiled)
  assert.equal(failed.ok, false)
  assert.equal(failed.map, null)
  assert.ok(failed.diagnostics.some(d => d.code === 'unsupported-external-tileset'))
  assert.ok(failed.diagnostics.some(d => d.code === 'unsupported-map-field' && d.field === 'staggeraxis'))

  delete tiled.tilesets[1]
  tiled.tilesets = [tiled.tilesets[0]]
  const ok = importTiled(tiled)
  assert.equal(ok.ok, true)
  assert.ok(ok.map)
  assert.ok(ok.diagnostics.some(d => d.code === 'unsupported-tileset-field' && d.field === 'wangsets'))
  assert.ok(ok.diagnostics.some(d => d.code === 'unsupported-layer-field' && d.field === 'tintcolor'))
  assert.ok(ok.diagnostics.some(d => d.code === 'unsupported-layer-type'))

  const tile = ok.map.tile(1)
  assert.equal(tile.solid, true)
  assert.equal(tile.cost, 3)
  assert.equal(tile.properties.solid, true)
  assert.equal(ok.map.tile(2).properties.kind, 'wave')
  assert.equal(ok.map.get('sea', 0), 1)
  assert.equal(ok.map.layer('sea').properties.depth, 4)
  const boat = ok.map.getObject(1)
  assert.equal(boat.name, 'boat')
  assert.equal(boat.layer, 'spawns')
  assert.equal(boat.properties.team, 'player')
  assert.equal(ok.map.resolveTile(2, 60).resolvedId, 1)

  const strict = importTiled(tiled, {strict: true})
  assert.equal(strict.ok, false)
  assert.throws(() => importTiled(tiled, {strict: true, throwOnError: true}), /Unsupported|Unrecognized|skipped/i)
})

test('breakwater islands.tilemap.json loads with expected reef shape', () => {
  assert.equal(islands.width, 8)
  assert.equal(islands.height, 8)
  assert.equal(islands.tileWidth, 32)
  assert.equal(islands.tileHeight, 32)
  assert.equal(islands.layers.length, 1)
  assert.equal(islands.layers[0].name, 'sea')
  assert.equal(islands.layers[0].data.length, 64)
  assert.deepEqual(islands.tiles['0'], {cost: 1})
  assert.deepEqual(islands.tiles['1'], {solid: true})

  const m = createTilemap(islands)
  assert.equal(m.width, 8)
  assert.equal(m.size, 64)
  assert.equal(m.hasLayer('sea'), true)
  for (let i = 0; i < 64; i++) {
    const expected = REEFS.includes(i) ? 1 : 0
    assert.equal(m.get('sea', i), expected, `cell ${i}`)
    assert.equal(m.isSolid(i), expected === 1)
    assert.equal(m.cost(i), expected === 1 ? Infinity : 1)
  }
  assert.equal(m.cell(9).solid, true)
  assert.equal(m.cell(57).solid, false)
})
