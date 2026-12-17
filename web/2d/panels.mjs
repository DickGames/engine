// Optional 2D UI helpers: nine-slice sprite emission into createFrame, and
// canvas text wrap/alignment via measureText. No module imports.

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TypeError('Expected finite ' + name)
  return value
}

function requireNonNeg(name, value) {
  requireFinite(name, value)
  if (value < 0) throw new RangeError('Expected non-negative ' + name)
  return value
}

function readRect(rect, label) {
  if (!rect || typeof rect !== 'object') throw new TypeError('Expected ' + label)
  if (Array.isArray(rect)) {
    if (rect.length !== 4) throw new TypeError('Expected ' + label + ' [x,y,w,h]')
    return {
      x: requireFinite(label + '.x', rect[0]),
      y: requireFinite(label + '.y', rect[1]),
      w: requireFinite(label + '.w', rect[2]),
      h: requireFinite(label + '.h', rect[3]),
    }
  }
  return {
    x: requireFinite(label + '.x', rect.x),
    y: requireFinite(label + '.y', rect.y),
    w: requireFinite(label + '.w', rect.w),
    h: requireFinite(label + '.h', rect.h),
  }
}

function readBorders(borders) {
  if (!borders || typeof borders !== 'object')
    throw new TypeError('Expected borders {left,right,top,bottom}')
  return {
    left: requireNonNeg('borders.left', borders.left ?? borders[0] ?? 0),
    right: requireNonNeg('borders.right', borders.right ?? borders[1] ?? 0),
    top: requireNonNeg('borders.top', borders.top ?? borders[2] ?? 0),
    bottom: requireNonNeg('borders.bottom', borders.bottom ?? borders[3] ?? 0),
  }
}

function fitPair(a, b, size) {
  const sum = a + b
  if (!(sum > size) || sum === 0) return [a, b]
  const s = size / sum
  return [a * s, b * s]
}

function emitPatch(frame, x, y, w, h, u, v, uw, vh, opts) {
  if (!(w > 0) || !(h > 0) || !(uw > 0) || !(vh > 0)) return
  frame.sprite(x, y, w, h, {...opts, u, v, uw, vh})
}

/**
 * Emit up to nine sprites for a nine-slice panel into an advanced frame.
 * `borders` are UV insets within `source` and preferred destination edge sizes
 * (1 UV unit ↔ 1 dest unit). When dest is smaller than opposing borders, those
 * dest edges shrink proportionally so the panel still fits.
 */
export function nineSlice(frame, rect, source, borders, opts = {}) {
  if (!frame || typeof frame.sprite !== 'function')
    throw new TypeError('Expected a frame with sprite()')
  const dest = readRect(rect, 'rect')
  if (!(dest.w >= 0) || !(dest.h >= 0)) throw new RangeError('Expected non-negative rect size')
  if (!source || typeof source !== 'object') throw new TypeError('Expected source')
  let u
  let v
  let uw
  let vh
  if (Array.isArray(source)) {
    if (source.length !== 4) throw new TypeError('Expected source [u,v,uw,vh]')
    u = requireFinite('source.u', source[0])
    v = requireFinite('source.v', source[1])
    uw = requireFinite('source.uw', source[2])
    vh = requireFinite('source.vh', source[3])
  } else {
    u = requireFinite('source.u', source.u)
    v = requireFinite('source.v', source.v)
    uw = requireFinite('source.uw', source.uw)
    vh = requireFinite('source.vh', source.vh)
  }
  if (!(uw >= 0) || !(vh >= 0)) throw new RangeError('Expected non-negative source size')

  const b = readBorders(borders)
  if (b.left + b.right > uw + 1e-9 || b.top + b.bottom > vh + 1e-9)
    throw new RangeError('Borders exceed source UV size')

  let dl = b.left
  let dr = b.right
  let dt = b.top
  let db = b.bottom
  ;[dl, dr] = fitPair(dl, dr, Math.max(0, dest.w))
  ;[dt, db] = fitPair(dt, db, Math.max(0, dest.h))

  const midW = Math.max(0, dest.w - dl - dr)
  const midH = Math.max(0, dest.h - dt - db)
  const uMid = Math.max(0, uw - b.left - b.right)
  const vMid = Math.max(0, vh - b.top - b.bottom)

  const x0 = dest.x
  const x1 = dest.x + dl
  const x2 = dest.x + dl + midW
  const y0 = dest.y
  const y1 = dest.y + dt
  const y2 = dest.y + dt + midH

  const u0 = u
  const u1 = u + b.left
  const u2 = u + b.left + uMid
  const v0 = v
  const v1 = v + b.top
  const v2 = v + b.top + vMid

  const spriteOpts = opts && typeof opts === 'object' ? opts : {}

  // Row 0
  emitPatch(frame, x0, y0, dl, dt, u0, v0, b.left, b.top, spriteOpts)
  emitPatch(frame, x1, y0, midW, dt, u1, v0, uMid, b.top, spriteOpts)
  emitPatch(frame, x2, y0, dr, dt, u2, v0, b.right, b.top, spriteOpts)
  // Row 1
  emitPatch(frame, x0, y1, dl, midH, u0, v1, b.left, vMid, spriteOpts)
  emitPatch(frame, x1, y1, midW, midH, u1, v1, uMid, vMid, spriteOpts)
  emitPatch(frame, x2, y1, dr, midH, u2, v1, b.right, vMid, spriteOpts)
  // Row 2
  emitPatch(frame, x0, y2, dl, db, u0, v2, b.left, b.bottom, spriteOpts)
  emitPatch(frame, x1, y2, midW, db, u1, v2, uMid, b.bottom, spriteOpts)
  emitPatch(frame, x2, y2, dr, db, u2, v2, b.right, b.bottom, spriteOpts)
}

function measureWidth(measure, text) {
  if (typeof measure === 'function') return requireFinite('width', measure(text))
  if (measure && typeof measure.measureText === 'function') {
    const m = measure.measureText(text)
    return requireFinite('width', m.width)
  }
  throw new TypeError('Expected measureText context or width function')
}

/** Split `text` into lines that fit `maxWidth` using canvas-style metrics. */
export function wrapText(measure, text, maxWidth) {
  if (typeof text !== 'string') throw new TypeError('Expected string text')
  requireFinite('maxWidth', maxWidth)
  if (!(maxWidth >= 0)) throw new RangeError('Expected non-negative maxWidth')
  if (text.length === 0) return ['']

  const paragraphs = text.split('\n')
  const lines = []
  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p]
    if (para.length === 0) {
      lines.push('')
      continue
    }
    const words = para.split(/[ \t]+/).filter(w => w.length > 0)
    if (words.length === 0) {
      lines.push('')
      continue
    }
    let line = words[0]
    for (let i = 1; i < words.length; i++) {
      const word = words[i]
      const trial = line + ' ' + word
      if (measureWidth(measure, trial) <= maxWidth) {
        line = trial
      } else {
        lines.push(line)
        line = word
        // Hard-break oversized tokens.
        while (measureWidth(measure, line) > maxWidth && line.length > 1) {
          let cut = line.length - 1
          while (cut > 1 && measureWidth(measure, line.slice(0, cut)) > maxWidth) cut--
          lines.push(line.slice(0, cut))
          line = line.slice(cut)
        }
      }
    }
    while (measureWidth(measure, line) > maxWidth && line.length > 1) {
      let cut = line.length - 1
      while (cut > 1 && measureWidth(measure, line.slice(0, cut)) > maxWidth) cut--
      lines.push(line.slice(0, cut))
      line = line.slice(cut)
    }
    lines.push(line)
  }
  return lines
}

function lineOffsetX(align, lineWidth, boxWidth) {
  if (align === 'center') return (boxWidth - lineWidth) / 2
  if (align === 'right' || align === 'end') return boxWidth - lineWidth
  return 0
}

/**
 * Wrap and draw text into a box with horizontal/vertical alignment.
 * Uses ctx.measureText for wrapping and per-line x placement.
 * Returns the laid-out lines.
 */
export function drawText(ctx, text, rect, opts = {}) {
  if (!ctx || typeof ctx.fillText !== 'function')
    throw new TypeError('Expected a canvas 2d context')
  const box = readRect(rect, 'rect')
  const align = opts.align ?? 'left'
  const valign = opts.valign ?? 'top'
  if (align !== 'left' && align !== 'center' && align !== 'right' && align !== 'start' && align !== 'end')
    throw new RangeError('Expected align left|center|right')
  if (valign !== 'top' && valign !== 'middle' && valign !== 'bottom')
    throw new RangeError('Expected valign top|middle|bottom')
  const lineHeight =
    opts.lineHeight != null
      ? requireFinite('lineHeight', opts.lineHeight)
      : requireFinite(
          'lineHeight',
          typeof opts.fontSize === 'number'
            ? opts.fontSize * 1.2
            : Number.parseFloat(ctx.font) || 16,
        )
  if (!(lineHeight > 0)) throw new RangeError('Expected positive lineHeight')

  const lines = wrapText(ctx, text, box.w)
  const widths = lines.map(line => measureWidth(ctx, line))
  const blockH = lines.length * lineHeight
  let y0 = box.y
  if (valign === 'middle') y0 = box.y + (box.h - blockH) / 2
  else if (valign === 'bottom') y0 = box.y + box.h - blockH

  const prevAlign = ctx.textAlign
  const prevBaseline = ctx.textBaseline
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  for (let i = 0; i < lines.length; i++) {
    const lx = box.x + lineOffsetX(align === 'start' ? 'left' : align, widths[i], box.w)
    ctx.fillText(lines[i], lx, y0 + i * lineHeight)
  }
  ctx.textAlign = prevAlign
  ctx.textBaseline = prevBaseline
  return lines
}
