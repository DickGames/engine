export function constrainPose(pose, limits) {
  const out = { ...pose };
  if (!limits) return out;
  for (const bone of Object.keys(out)) {
    const range = limits[bone];
    if (!range) continue;
    const angle = out[bone] && out[bone].angle !== undefined ? out[bone].angle : out[bone];
    let [min, max] = Array.isArray(range) ? range : [range.min, range.max];
    let value = Number(angle);
    if (!Number.isFinite(value)) continue;
    if (Number.isFinite(min) && Number.isFinite(max) && min > max) {
      const t = min;
      min = max;
      max = t;
    }
    if (Number.isFinite(min) && value < min) value = min;
    if (Number.isFinite(max) && value > max) value = max;
    if (out[bone] && typeof out[bone] === 'object') out[bone] = { ...out[bone], angle: value };
    else out[bone] = value;
  }
  return out;
}

export function drawSkin(ctx, image, points, uv, triangles) {
  if (!ctx || !image || !Array.isArray(points) || !Array.isArray(uv) || !Array.isArray(triangles)) return;
  if (points.length < 3 || uv.length < 3 || triangles.length < 3) return;
  const count = Math.min(points.length, uv.length);
  const validPoint = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const validUv = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const imageW = image.naturalWidth || image.videoWidth || image.width || 0;
  const imageH = image.naturalHeight || image.videoHeight || image.height || 0;
  if (!imageW || !imageH) return;

  ctx.save();
  try {
    for (let i = 0; i + 2 < triangles.length; i += 3) {
      const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
      if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c)) continue;
      if (a < 0 || b < 0 || c < 0 || a >= count || b >= count || c >= count) continue;
      if (a === b || b === c || a === c) continue;
      const pa = points[a], pb = points[b], pc = points[c];
      const ta = uv[a], tb = uv[b], tc = uv[c];
      if (!validPoint(pa) || !validPoint(pb) || !validPoint(pc)) continue;
      if (!validUv(ta) || !validUv(tb) || !validUv(tc)) continue;

      const ax = pa.x, ay = pa.y, bx = pb.x, by = pb.y, cx = pc.x, cy = pc.y;
      const uax = ta.x * imageW, uay = ta.y * imageH;
      const ubx = tb.x * imageW, uby = tb.y * imageH;
      const ucx = tc.x * imageW, ucy = tc.y * imageH;

      const dux = ubx - uax, duy = uby - uay;
      const dvx = ucx - uax, dvy = ucy - uay;
      const det = dux * dvy - duy * dvx;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-9) continue;

      const dpx = bx - ax, dpy = by - ay;
      const dqx = cx - ax, dqy = cy - ay;
      if (Math.abs(dpx*dqy - dpy*dqx) < 1e-9) continue;
      // Map source image pixels → destination triangle (ctx.transform applies this to drawImage).
      const m11 = (dpx * dvy - dqx * duy) / det;
      const m12 = (dqx * dux - dpx * dvx) / det;
      const m21 = (dpy * dvy - dqy * duy) / det;
      const m22 = (dqy * dux - dpy * dvx) / det;
      const tx = ax - m11 * uax - m12 * uay;
      const ty = ay - m21 * uax - m22 * uay;
      if (![m11, m12, m21, m22, tx, ty].every(Number.isFinite)) continue;

      ctx.save();
      try {
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.clip();
        ctx.transform(m11, m21, m12, m22, tx, ty);
        ctx.drawImage(image, 0, 0);
      } finally {
        ctx.restore();
      }
    }
  } finally {
    ctx.restore();
  }
}
