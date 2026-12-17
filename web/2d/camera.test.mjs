import test from 'node:test'
import assert from 'node:assert/strict'
import { createCamera, createProjection, hitTest, hitTestAll } from './camera.mjs'

function assertNear(actual, expected, eps = 1e-9, msg) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    msg ?? `Expected ${actual} to be within ${eps} of ${expected}`,
  )
}

test('CSS <-> virtual <-> buffer <-> world roundtrip with DPR, letterbox, safe margins, and negatives', () => {
  const cam = createCamera({
    width: 320,
    height: 180,
    dpr: 2.5,
    x: -42.5,
    y: 17.25,
    zoom: 1.75,
  })
  cam.resize(800, 600, 2.5)
  cam.setSafe({ top: 20, bottom: 20, left: 40, right: 40 })

  assert.equal(cam.bufferWidth, 800)
  assert.equal(cam.bufferHeight, 450)
  assertNear(cam.viewport.scale, 2.25)

  const originLeft = 18
  const originTop = 12
  const samples = [
    [0, 0],
    [-42.5, 17.25],
    [-120.75, -88.5],
    [250.25, -14.125],
    [12.5, 95.5],
  ]

  for (const [wx, wy] of samples) {
    const v = cam.worldToVirtual(wx, wy)
    const wFromV = cam.virtualToWorld(v.x, v.y)
    assertNear(wFromV.x, wx)
    assertNear(wFromV.y, wy)

    const b = cam.worldToBuffer(wx, wy)
    assertNear(b.x, v.x * 2.5)
    assertNear(b.y, v.y * 2.5)
    const wFromB = cam.bufferToWorld(b.x, b.y)
    assertNear(wFromB.x, wx)
    assertNear(wFromB.y, wy)

    const css = cam.worldToCss(wx, wy, originLeft, originTop)
    const bufFromCss = cam.cssToBuffer(css.x, css.y, originLeft, originTop)
    assertNear(bufFromCss.x, b.x)
    assertNear(bufFromCss.y, b.y)
    const cssFromBuf = cam.bufferToCss(b.x, b.y, originLeft, originTop)
    assertNear(cssFromBuf.x, css.x)
    assertNear(cssFromBuf.y, css.y)

    const wFromCss = cam.cssToWorld(css.x, css.y, originLeft, originTop)
    assertNear(wFromCss.x, wx)
    assertNear(wFromCss.y, wy)
  }

  // Camera center maps to viewport center and is inside.
  const centerCss = cam.worldToCss(-42.5, 17.25, originLeft, originTop)
  const centerBack = cam.cssToWorld(centerCss.x, centerCss.y, originLeft, originTop)
  assert.equal(centerBack.inside, true)

  // Point in the safe/letterbox margin reports inside === false.
  const outside = cam.cssToWorld(originLeft + 5, originTop + 5, originLeft, originTop)
  assert.equal(outside.inside, false)

  // View and buffer matrices agree with point transforms.
  const vm = cam.viewMatrix()
  const bm = cam.bufferMatrix()
  const pt = cam.worldToVirtual(-10, 20)
  const bpt = cam.worldToBuffer(-10, 20)
  assertNear(vm.a * -10 + vm.tx, pt.x)
  assertNear(vm.d * 20 + vm.ty, pt.y)
  assertNear(bm.a * -10 + bm.tx, bpt.x)
  assertNear(bm.d * 20 + bm.ty, bpt.y)

  const vis = cam.visibleBounds()
  assertNear(vis.width, 320 / 1.75)
  assertNear(vis.height, 180 / 1.75)
  assertNear((vis.minX + vis.maxX) * 0.5, -42.5)
  assertNear((vis.minY + vis.maxY) * 0.5, 17.25)
})

test('orthographic projection roundtrips centers, negatives, and deterministic common edges', () => {
  const proj = createProjection({
    type: 'ortho',
    tileWidth: 32,
    tileHeight: 24,
    originX: -16,
    originY: 8,
  })
  const cam = createCamera({
    width: 320,
    height: 180,
    dpr: 2,
    x: -20,
    y: -10,
    zoom: 1.5,
    projection: proj,
  })
  cam.resize(640, 360, 2)

  const cells = [
    [0, 0],
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [-1, -1],
    [-5, -3],
    [7, -4],
    [-6, 9],
  ]

  for (const [col, row] of cells) {
    const center = proj.cellToWorld(col, row, 'center')
    assert.deepEqual(proj.worldToCell(center.x, center.y), { col, row })

    const css = cam.cellToCss(col, row, 10, 20)
    const back = cam.cssToCell(css.x, css.y, 10, 20)
    assert.equal(back.col, col)
    assert.equal(back.row, row)

    const buf = cam.cellToBuffer(col, row)
    assert.deepEqual(cam.bufferToCell(buf.x, buf.y), { col, row })
  }

  // Common vertical edge between (-1, -2) and (0, -2) lies at x = originX = -16.
  const yMid = proj.cellToWorld(0, -2).y
  assert.deepEqual(proj.worldToCell(-16 - 1e-6, yMid), { col: -1, row: -2 })
  assert.deepEqual(proj.worldToCell(-16, yMid), { col: 0, row: -2 })
  assert.deepEqual(proj.worldToCell(-16 + 1e-6, yMid), { col: 0, row: -2 })

  // Common horizontal edge between (2, -1) and (2, 0) lies at y = originY = 8.
  const xMid = proj.cellToWorld(2, 0).x
  assert.deepEqual(proj.worldToCell(xMid, 8 - 1e-6), { col: 2, row: -1 })
  assert.deepEqual(proj.worldToCell(xMid, 8), { col: 2, row: 0 })
  assert.deepEqual(proj.worldToCell(xMid, 8 + 1e-6), { col: 2, row: 0 })

  // Shared 4-cell corner between (-1,-1), (0,-1), (-1,0), (0,0) belongs deterministically to (0,0).
  assert.deepEqual(proj.worldToCell(-16, 8), { col: 0, row: 0 })

  const poly = proj.cellPolygon(-1, -1)
  assert.equal(poly.length, 4)
  assert.deepEqual(proj.cellBounds(-1, -1), {
    minX: -48,
    minY: -16,
    maxX: -16,
    maxY: 8,
  })
})

test('isometric projection roundtrips centers, negatives, and deterministic diamond common edges', () => {
  const proj = createProjection({
    type: 'isometric',
    tileWidth: 64,
    tileHeight: 32,
    originX: 12,
    originY: -8,
  })
  const cam = createCamera({
    width: 320,
    height: 180,
    dpr: 2,
    x: 0,
    y: 0,
    zoom: 1.25,
    projection: proj,
  })
  cam.resize(640, 360, 2)

  const cells = [
    [0, 0],
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [-1, -1],
    [-4, -3],
    [3, -5],
    [-5, 4],
    [6, 7],
  ]

  for (const [col, row] of cells) {
    const center = proj.cellToWorld(col, row, 'center')
    assert.deepEqual(proj.worldToCell(center.x, center.y), { col, row })

    const css = cam.cellToCss(col, row, 5, 15)
    const back = cam.cssToCell(css.x, css.y, 5, 15)
    assert.equal(back.col, col)
    assert.equal(back.row, row)
  }

  // Common edge between (col, row) and (col + 1, row): anchor { x: 1, y: t } on (col, row)
  // equals anchor { x: 0, y: t } on (col + 1, row). Must deterministically pick (col + 1, row).
  for (const [col, row] of [
    [0, 0],
    [-1, -1],
    [-3, 2],
    [2, -2],
  ]) {
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const edgeA = proj.cellToWorld(col, row, { x: 1, y: t })
      const edgeB = proj.cellToWorld(col + 1, row, { x: 0, y: t })
      assertNear(edgeA.x, edgeB.x)
      assertNear(edgeA.y, edgeB.y)

      // Exact edge -> deterministically (col + 1, row)
      assert.deepEqual(proj.worldToCell(edgeA.x, edgeA.y), { col: col + 1, row })
      // Slightly inside (col, row) -> (col, row)
      const leftOfEdge = proj.cellToWorld(col, row, { x: 1 - 1e-5, y: t })
      assert.deepEqual(proj.worldToCell(leftOfEdge.x, leftOfEdge.y), { col, row })
      // Slightly inside (col + 1, row) -> (col + 1, row)
      const rightOfEdge = proj.cellToWorld(col + 1, row, { x: 1e-5, y: t })
      assert.deepEqual(proj.worldToCell(rightOfEdge.x, rightOfEdge.y), { col: col + 1, row })
    }

    // Common edge between (col, row) and (col, row + 1): deterministically (col, row + 1).
    for (const t of [0.15, 0.5, 0.85]) {
      const edge = proj.cellToWorld(col, row, { x: t, y: 1 })
      assert.deepEqual(proj.worldToCell(edge.x, edge.y), { col, row: row + 1 })
      const above = proj.cellToWorld(col, row, { x: t, y: 1 - 1e-5 })
      assert.deepEqual(proj.worldToCell(above.x, above.y), { col, row })
      const below = proj.cellToWorld(col, row + 1, { x: t, y: 1e-5 })
      assert.deepEqual(proj.worldToCell(below.x, below.y), { col, row: row + 1 })
    }

    // Shared 4-diamond vertex at bottom of (col, row) -> deterministically (col + 1, row + 1).
    const vtx = proj.cellToWorld(col, row, 'bottom')
    assert.deepEqual(proj.worldToCell(vtx.x, vtx.y), { col: col + 1, row: row + 1 })
  }

  const poly = proj.cellPolygon(0, 0)
  assert.deepEqual(poly, [
    { x: 12, y: -8 },
    { x: 44, y: 8 },
    { x: 12, y: 24 },
    { x: -20, y: 8 },
  ])
  assert.deepEqual(proj.cellBounds(0, 0), { minX: -20, minY: -8, maxX: 44, maxY: 24 })
})

test('anchored zoom keeps world point fixed under virtual, CSS, and buffer pointers', () => {
  const cam = createCamera({
    width: 320,
    height: 180,
    dpr: 2,
    x: 10,
    y: -15,
    zoom: 1,
    minZoom: 0.5,
    maxZoom: 4,
  })
  cam.resize(640, 480, 2)

  // Virtual anchor zoom
  const anchorV = { x: 240, y: 45 }
  const beforeV = cam.virtualToWorld(anchorV.x, anchorV.y)
  cam.zoomAt(2.5, anchorV.x, anchorV.y)
  const afterV = cam.virtualToWorld(anchorV.x, anchorV.y)
  assertNear(afterV.x, beforeV.x)
  assertNear(afterV.y, beforeV.y)

  // CSS anchor zoom with non-zero origin
  const cssX = 412
  const cssY = 230
  const beforeCss = cam.cssToWorld(cssX, cssY, 20, 10)
  cam.zoomAtCss(1.25, cssX, cssY, 20, 10)
  const afterCss = cam.cssToWorld(cssX, cssY, 20, 10)
  assertNear(afterCss.x, beforeCss.x)
  assertNear(afterCss.y, beforeCss.y)

  // Buffer anchor zoom
  const bx = 110
  const by = 290
  const beforeBuf = cam.bufferToWorld(bx, by)
  cam.zoomAtBuffer(3, bx, by)
  const afterBuf = cam.bufferToWorld(bx, by)
  assertNear(afterBuf.x, beforeBuf.x)
  assertNear(afterBuf.y, beforeBuf.y)

  // Clamping to minZoom / maxZoom
  assert.equal(cam.zoomBy(100), 4)
  assert.equal(cam.zoom, 4)
  assert.equal(cam.setZoom(0.01), 0.5)
  assert.equal(cam.zoom, 0.5)
  cam.setZoomLimits(1, 2)
  assert.equal(cam.zoom, 1)
})

test('pan, bounds clamping, and target follow with smoothing and deadzone', () => {
  const cam = createCamera({
    width: 200,
    height: 100,
    bounds: { minX: -100, minY: -50, maxX: 300, maxY: 250 },
  })

  cam.setPosition(-500, -500)
  assert.equal(cam.x, 0)
  assert.equal(cam.y, 0)

  cam.setPosition(500, 500)
  assert.equal(cam.x, 200)
  assert.equal(cam.y, 200)

  // panScreen drags world under pointer
  cam.setPosition(100, 100)
  cam.setZoom(2)
  const grabBefore = cam.virtualToWorld(60, 40)
  cam.panScreen(20, -10)
  const grabAfter = cam.virtualToWorld(80, 30)
  assertNear(grabAfter.x, grabBefore.x)
  assertNear(grabAfter.y, grabBefore.y)

  // Zooming out wider than bounds centers camera inside bounds
  cam.setZoom(0.25)
  assert.equal(cam.x, 100)
  assert.equal(cam.y, 100)

  // Follow with deadzone (instant)
  cam.setBounds(null)
  cam.setZoom(1)
  cam.setPosition(0, 0)
  const target = { x: 0, y: 0 }
  cam.follow(target, { smoothing: 0, deadzone: { width: 20, height: 10 } })
  target.x = 8
  target.y = -4
  cam.update(0.016)
  assert.equal(cam.x, 0)
  assert.equal(cam.y, 0)
  target.x = 15
  target.y = -12
  cam.update(0.016)
  assert.equal(cam.x, 5)
  assert.equal(cam.y, -7)

  // Exponential follow smoothing is frame-rate independent
  const a = createCamera({ width: 200, height: 100 })
  const b = createCamera({ width: 200, height: 100 })
  a.follow(() => ({ x: 100, y: -60 }), { smoothing: 4, offsetX: 10, offsetY: -5 })
  b.follow(() => ({ x: 100, y: -60 }), { smoothing: 4, offsetX: 10, offsetY: -5 })
  a.update(0.1)
  a.update(0.1)
  b.update(0.2)
  assertNear(a.x, b.x, 1e-12)
  assertNear(a.y, b.y, 1e-12)
  assert.ok(a.x > 0 && a.x < 110)

  // Unfollow stops tracking; null target is a safe no-op
  const prevX = a.x
  a.unfollow()
  a.update(1)
  assert.equal(a.x, prevX)

  b.follow(() => null)
  const bx = b.x
  b.update(1)
  assert.equal(b.x, bx)
})

test('parallax, pixel snapping, and independent HUD coordinates', () => {
  const cam = createCamera({
    width: 320,
    height: 180,
    dpr: 2,
    x: 0,
    y: 0,
    zoom: 1,
  })
  cam.resize(640, 360, 2)

  // Parallax layers
  cam.setPosition(100, -40)
  const worldPt = cam.worldToVirtual(100, -40, 1)
  const midPt = cam.worldToVirtual(50, -20, 0.5)
  const fixedPt = cam.worldToVirtual(0, 0, 0)
  const splitPt = cam.worldToVirtual(50, -10, { x: 0.5, y: 0.25 })
  assertNear(worldPt.x, 160)
  assertNear(worldPt.y, 90)
  assertNear(midPt.x, 160)
  assertNear(midPt.y, 90)
  assertNear(fixedPt.x, 160)
  assertNear(fixedPt.y, 90)
  assertNear(splitPt.x, 160)
  assertNear(splitPt.y, 90)

  // Inverse holds for all parallax factors including 0
  for (const p of [0, 0.5, 1, 1.5, { x: 0.25, y: 0.75 }]) {
    const v = cam.worldToVirtual(-33.5, 41.25, p)
    const w = cam.virtualToWorld(v.x, v.y, p)
    assertNear(w.x, -33.5)
    assertNear(w.y, 41.25)
  }

  // Virtual pixel snap keeps logical camera position smooth, snaps rendered output, preserves inverse
  cam.setPixelSnap('virtual')
  cam.setPosition(10.3, -20.7)
  assert.equal(cam.x, 10.3)
  assert.equal(cam.y, -20.7)
  const snappedV = cam.worldToVirtual(0, 0)
  assert.equal(Number.isInteger(snappedV.x), true)
  assert.equal(Number.isInteger(snappedV.y), true)
  const invV = cam.virtualToWorld(snappedV.x, snappedV.y)
  assertNear(invV.x, 0)
  assertNear(invV.y, 0)

  // Buffer pixel snap snaps to integer device pixels (1 / dpr in virtual space)
  cam.setPixelSnap('buffer')
  const snappedB = cam.worldToBuffer(0, 0)
  assert.equal(Number.isInteger(snappedB.x), true)
  assert.equal(Number.isInteger(snappedB.y), true)
  const invB = cam.bufferToWorld(snappedB.x, snappedB.y)
  assertNear(invB.x, 0)
  assertNear(invB.y, 0)

  // HUD is independent of camera pan and zoom
  cam.setPixelSnap(false)
  const hudCssBefore = cam.hud.hudToCss(20, 15, 5, 10)
  cam.setPosition(999, -500)
  cam.setZoom(3.5)
  const hudCssAfter = cam.hud.hudToCss(20, 15, 5, 10)
  assert.deepEqual(hudCssAfter, hudCssBefore)
  const hudBack = cam.hud.cssToHud(hudCssAfter.x, hudCssAfter.y, 5, 10)
  assertNear(hudBack.x, 20)
  assertNear(hudBack.y, 15)
  assert.equal(hudBack.inside, true)
  assert.deepEqual(cam.hud.viewMatrix(), { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 })
  assert.deepEqual(cam.hud.bufferMatrix(), { a: 2, b: 0, c: 0, d: 2, tx: 0, ty: 0 })
  assert.deepEqual(cam.hud.anchor(1, 0, -16, 12), { x: 304, y: 12 })
})

test('deterministic hit testing resolves overlapping objects and shared edges', () => {
  const back = { id: 'back', x: 0, y: 0, width: 20, height: 20, z: 0 }
  const frontByOrder = { id: 'frontByOrder', x: 5, y: 5, width: 20, height: 20, z: 0 }
  const highZ = { id: 'highZ', x: 5, y: 5, width: 10, height: 10, z: 2 }
  const hidden = { id: 'hidden', x: 5, y: 5, width: 10, height: 10, z: 10, visible: false }
  const nonInteractive = {
    id: 'nonInteractive',
    x: 5,
    y: 5,
    width: 10,
    height: 10,
    z: 10,
    interactive: false,
  }

  assert.equal(hitTest(7, 7, [highZ, back, frontByOrder, hidden, nonInteractive])?.id, 'highZ')
  assert.deepEqual(
    hitTestAll(7, 7, [highZ, back, frontByOrder, hidden, nonInteractive]).map(i => i.id),
    ['highZ', 'frontByOrder', 'back'],
  )

  // Isometric-style sortY depth order on same z
  const upper = { id: 'upper', x: 0, y: 0, width: 30, height: 30, z: 1, sortY: 20 }
  const lower = { id: 'lower', x: 0, y: 0, width: 30, height: 30, z: 1, sortY: 45 }
  assert.equal(hitTest(10, 10, [lower, upper])?.id, 'lower')
  assert.equal(hitTest(10, 10, [upper, lower])?.id, 'lower')

  // Shared edge between adjacent AABBs is half-open [min, max): only right item owns x = 10
  const left = { id: 'left', minX: 0, minY: 0, maxX: 10, maxY: 10 }
  const right = { id: 'right', minX: 10, minY: 0, maxX: 20, maxY: 10 }
  assert.deepEqual(
    hitTestAll(10, 5, [left, right]).map(i => i.id),
    ['right'],
  )
  assert.deepEqual(
    hitTestAll(10 - 1e-6, 5, [left, right]).map(i => i.id),
    ['left'],
  )

  // Camera hitCss returns null outside letterboxed viewport
  const cam = createCamera({ width: 100, height: 100, x: 50, y: 50 })
  cam.resize(200, 100, 1)
  const item = { id: 'box', x: 0, y: 0, width: 100, height: 100 }
  assert.equal(cam.hitCss(10, 50, [item]), null) // in left letterbox bar
  assert.equal(cam.hitCss(100, 50, [item])?.id, 'box')
})

test('external viewport interop, zero-size container, and edge validation failures', () => {
  // Duck-typed external viewport (same contract as createViewport in input.mjs)
  const ext = {
    width: 160,
    height: 90,
    dpr: 2,
    bufferWidth: 320,
    bufferHeight: 180,
    clientToVirtual: (cx, cy) => ({ x: cx / 2, y: cy / 2, inside: true }),
    virtualToClient: (vx, vy) => ({ x: vx * 2, y: vy * 2 }),
    resize() {},
    setVirtual() {},
    setSafe() {},
  }
  const camExt = createCamera({ viewport: ext, x: 0, y: 0 })
  assertNear(camExt.cssToWorld(160, 90).x, 0)
  assertNear(camExt.cssToWorld(160, 90).y, 0)

  // Zero-size CSS container degrades cleanly without NaN/Infinity
  const cam = createCamera({
    width: 320,
    height: 180,
    projection: { type: 'ortho', tileWidth: 16 },
  })
  cam.resize(0, 0)
  const z = cam.cssToCell(50, 50)
  assert.equal(z.inside, false)
  assert.equal(Number.isFinite(z.col), true)
  assert.equal(Number.isFinite(z.row), true)

  // Constructor and method validation failures
  assert.throws(() => createCamera({ width: 0, height: 100 }), RangeError)
  assert.throws(() => createCamera({ width: 100, height: -5 }), RangeError)
  assert.throws(() => createCamera({ width: 100, height: 100, dpr: 0 }), RangeError)
  assert.throws(() => createCamera({ width: 100, height: 100, zoom: 0 }), RangeError)
  assert.throws(
    () => createCamera({ width: 100, height: 100, minZoom: 4, maxZoom: 2 }),
    RangeError,
  )
  assert.throws(
    () => createCamera({ width: 100, height: 100, pixelSnap: 'invalid' }),
    RangeError,
  )
  assert.throws(
    () =>
      createCamera({
        width: 100,
        height: 100,
        bounds: { minX: 10, maxX: 5, minY: 0, maxY: 10 },
      }),
    RangeError,
  )
  assert.throws(() => createProjection({ type: 'hex', tileWidth: 32 }), RangeError)
  assert.throws(() => createProjection({ type: 'ortho', tileWidth: 0 }), RangeError)

  const noProj = createCamera({ width: 100, height: 100 })
  assert.throws(() => noProj.worldToCell(0, 0), /no projection/)
  assert.throws(() => noProj.cellToWorld(0, 0), /no projection/)
  assert.throws(() => noProj.setPosition(NaN, 0), RangeError)
  assert.throws(() => noProj.pan(Infinity, 0), RangeError)
  assert.throws(() => noProj.zoomAt(0, 10, 10), RangeError)
  assert.throws(() => noProj.zoomBy(-2), RangeError)
  assert.throws(() => noProj.update(-0.016), RangeError)
  assert.throws(() => noProj.resize(-1, 100), RangeError)
  assert.throws(() => noProj.resize(100, 100, 0), RangeError)
  assert.throws(() => noProj.follow({ x: 0, y: 0 }, { smoothing: -1 }), RangeError)
  assert.throws(() => noProj.worldToVirtual(0, 0, NaN), RangeError)
  assert.throws(() => hitTestAll(0, 0, null), TypeError)
})
