// Projected hit circles and ballistic arcs. Screen px / world units only.

export function hitTarget(targets, x, y, touch = false) {
  const minR = touch ? 22 : 10
  let best = null, bestDist = Infinity, bestDepth = Infinity
  for (const t of targets) {
    const r = Math.max(t.r ?? 0, minR)
    const dist = Math.hypot(t.x - x, t.y - y)
    if (dist > r) continue
    const depth = t.depth ?? Infinity
    if (dist < bestDist || (dist === bestDist && depth < bestDepth)) {
      best = t
      bestDist = dist
      bestDepth = depth
    }
  }
  return best
}

export function throwArc(origin, velocity, gravity, ground, step = .05) {
  const [ox, oy, oz] = origin, [vx, vy, vz] = velocity
  const path = [], maxT = 3
  if (!Number.isFinite(step) || step < .001) return []
  let prev = null, prevH = 0
  for (let i = 0, t = 0; ; i++, t = Math.min(i * step, maxT)) {
    const x = ox + vx * t
    const y = oy + vy * t - .5 * gravity * t * t
    const z = oz + vz * t
    const gy = ground(x, z)
    const h = y - gy
    if (h <= 0) {
      if (!prev) {
        path.push([x, gy, z])
        return path
      }
      const a = prevH / (prevH - h)
      const ix = prev[0] + (x - prev[0]) * a
      const iy = prev[1] + (y - prev[1]) * a
      const iz = prev[2] + (z - prev[2]) * a
      path.push([ix, iy, iz])
      return path
    }
    const p = [x, y, z]
    path.push(p)
    prev = p
    prevH = h
    if (t >= maxT) return path
  }
}

// Choose a smooth underhand arc through the target. Beyond the reachable
// envelope, use the maximum range solution and report the shortfall.
export function aimAt(origin, target, maxSpeed, gravity=9.81, maxPitch=1.2) {
  if(!Number.isFinite(maxPitch)||maxPitch<-.35||maxPitch>1.200001)return null
  if (![...origin,...target,maxSpeed,gravity].every(Number.isFinite)||!(maxSpeed>0&&gravity>0))return null
  const [x,y,z]=target.map((v,i)=>v-origin[i])
  const range=Math.hypot(x,z),yaw=Math.atan2(x,z)
  if(range<.001)return null
  const v2=maxSpeed*maxSpeed
  const peak=Math.max(0,v2-2*gravity*y)
  // At a restricted elevation the farthest reachable point can be
  // much closer than the unconstrained optimum.
  const best=Math.min(maxPitch,Math.atan2(maxSpeed,Math.sqrt(peak)))
  const vy=maxSpeed*Math.sin(best),discY=vy*vy-2*gravity*y
  const maxRange=discY<0?0:Math.max(0,maxSpeed*Math.cos(best)*(vy+Math.sqrt(discY))/gravity)
  const d=Math.max(.001,Math.min(maxRange,range))
  // v² = g*d²*(1+tan²)/(2*(d*tan-y)). Select the low arc when
  // the natural pitch is possible and lift it near maximum range.
  const disc=Math.max(0,v2*v2-gravity*(gravity*d*d+2*v2*y))
  const low=Math.atan2(v2-Math.sqrt(disc),gravity*d)
  const high=Math.atan2(v2+Math.sqrt(disc),gravity*d)
  const pitch=Math.min(1.2,maxPitch,high,Math.max(.40,low))
  const t=Math.tan(pitch),den=2*(d*t-y)
  const speed=maxRange===0||den<=0?maxSpeed:Math.sqrt(gravity*d*d*(1+t*t)/den)
  const power=Math.min(1,Math.max(.1,speed/maxSpeed))
  return {yaw,pitch,power,reachable:range<=maxRange&&low<=pitch+1e-6&&speed>=.1*maxSpeed}
}
