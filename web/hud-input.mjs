// Standard Gamepad API positions, independent of controller brand.
// Poll once per frame. Disconnect releases every axis and button.
export function standardPad(dead = .18) {
  let held = new Set(), previous
  function stick(x=0,y=0) {
    const r=Math.hypot(x,y)
    if(r<=dead)return [0,0]
    const gain=Math.min(1,(r-dead)/(1-dead))/r
    return [x*gain,y*gain]
  }
  return pads=>{
    const pad=Array.from(pads).find(p=>p?.connected!==false && p?.mapping==='standard')
    if(previous!==pad?.index)held.clear()
    previous=pad?.index
    const axes=pad?.axes??[]
    const buttons=new Set()
    pad?.buttons.forEach((b,i)=>{if(b.pressed)buttons.add(i)})
    const pressed=[...buttons].filter(i=>!held.has(i))
    held=buttons
    return {connected:!!pad,move:stick(axes[0],axes[1]),look:stick(axes[2],axes[3]),pressed}
  }
}
// Pass only eligible targets. Keep the current one until another is clearly closer.
export function nearestTarget(candidates,current,margin=.35){
  let best=null,active=null
  for(const c of candidates){
    if(!Number.isFinite(c.distance)||c.distance<0)continue
    if(c.id===current)active=c
    if(!best||c.distance<best.distance)best=c
  }
  return active&&active.distance<=best.distance+margin?active:best
}
