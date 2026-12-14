// World-space ray [origin xyz, normalized direction xyz], Y up.
export function pickSurface(ray, height, max = 40, stride = .12) {
  if (ray.length !== 6 || !ray.every(Number.isFinite) || !(stride > 0) || !Number.isFinite(max)) return null
  const [x,y,z,u,v,w] = ray
  const sample = t => height(x+u*t,z+w*t)
  for (let i=1; i<=Math.min(2048,Math.ceil(max/stride)); i++) {
    let hi=Math.min(max,i*stride)
    if (!(y+v*hi<=sample(hi))) continue
    let lo=(i-1)*stride
    for(let j=0;j<10;j++){
      const t=(lo+hi)/2
      if (y+v*t<=sample(t)) hi=t
      else lo=t
    }
    const h=sample(hi)
    // A vertical face isn't a placement surface.
    return Math.abs(h-y-v*hi)<.04 ? [x+u*hi,h,z+w*hi] : null
  }
  return null
}

// Ignore modified shortcuts and native controls, including an ancestor editor.
export function sceneKey(event) {
  return !event.defaultPrevented && !event.isComposing && !event.altKey && !event.metaKey &&
    !event.ctrlKey && !event.target?.closest?.('input,textarea,select,button,a,summary,[contenteditable]:not([contenteditable=false]),[role=dialog]')
}

// World-space following is independent of orbit changes. Caller supplies actual
// motor positions. Abort if blocked for too long instead of teleporting.
export function followRoute(points, stallSeconds=.8) {
  let index=0, best=Infinity, stalled=0
  return (x,z,dt)=>{
    while(index<points.length){
      const [a,b]=points[index], d=Math.hypot(a-x,b-z)
      if (d<.14){ index++; best=Infinity; stalled=0; continue }
      if (d<best-.018){best=d;stalled=0}
      else stalled+=dt
      if (stalled>stallSeconds) return null
      const scale=Math.min(1,d*3)/d
      return [(a-x)*scale,(b-z)*scale]
    }
    return []
  }
}

// Project a yaw-oriented box to a convex outline for a pointer or placement HUD.
export function boxOutline(center,size,yaw,project) {
  const [x,y,z]=center, c=Math.cos(yaw),s=Math.sin(yaw),points=[]
  for(const dx of [-size[0]/2,size[0]/2])for(const dy of [-size[1]/2,size[1]/2])
    for(const dz of [-size[2]/2,size[2]/2]){
      const p=project(x+c*dx+s*dz,y+dy,z-s*dx+c*dz)
      if(!p)return []
      points.push(p)
    }
  points.sort((a,b)=>a[0]-b[0]||a[1]-b[1])
  function half(seq){
    const side=[]
    for(const p of seq){
      while(side.length>1){
        const a=side.at(-2),b=side.at(-1)
        if((b[0]-a[0])*(p[1]-a[1])>(b[1]-a[1])*(p[0]-a[0]))break
        side.pop()
      }
      side.push(p)
    }
    return side.slice(0,-1)
  }
  return [...half(points),...half(points.reverse())]
}
