// Bottom-centred rectangles in CSS pixels. Supply candidates in priority order.
// Defer expensive line-of-sight tests until a label has free screen space.
export function screenLabels(candidates, width, height, gap = 0) {
  const placed = []
  for (const item of candidates) {
    const {x, y, w, h} = item
    if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0 ||
        x+w/2 <= 0 || x-w/2 >= width || y <= 0 || y-h >= height) continue
    if (placed.some(p => Math.abs(x-p.x) < (w+p.w)/2+gap &&
        y-h < p.y+gap && p.y-p.h < y+gap)) continue
    if (!item.visible || item.visible()) placed.push(item)
  }
  return placed
}
