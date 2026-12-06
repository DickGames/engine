// Angles use screen coordinates. The host owns labels, trigger placement and actions.
export function fanOffsets(count, radius, start = 180, end = 270) {
  if (!Number.isInteger(count) || count < 0 || ![radius,start,end].every(Number.isFinite) || radius < 0)
    throw new RangeError('Invalid fan geometry')
  return Array.from({length:count}, (_,i) => {
    const angle = (start + (end-start)*(count===1 ? 0.5 : i/(count-1))) * Math.PI/180
    return [Math.round(radius*Math.cos(angle))||0, Math.round(radius*Math.sin(angle))||0]
  })
}

// Position the panel at the trigger centre. Children are native buttons centred
// at (0,0) by the host stylesheet. Recompute on each opening for dynamic lists.
export function bindActionFan(trigger,panel,options) {
  const doc=trigger.ownerDocument,win=doc.defaultView,abort=new AbortController()
  const listen=(node,type,fn)=>node.addEventListener(type,fn,{signal:abort.signal})
  const items=()=>Array.from(panel.querySelectorAll('button:not([hidden])'))
  const enabled=()=>items().filter(b=>!b.disabled)
  function close(focus=false){
    panel.hidden=true
    trigger.setAttribute('aria-expanded','false')
    if(focus)trigger.focus({preventScroll:true})
  }
  function open(keyboard=false){
    options.beforeOpen?.()
    const buttons=items(),offsets=fanOffsets(buttons.length,options.radius,options.start,options.end)
    panel.hidden=false
    trigger.setAttribute('aria-expanded','true')
    if (!options.externalLayout?.()) buttons.forEach((b,i)=>{
      const [x,y]=offsets[i],at='translate('+x+'px,'+y+'px)'
      b.getAnimations?.().forEach(a=>a.cancel())
      b.style.transform=at
      if(!win.matchMedia('(prefers-reduced-motion: reduce)').matches)b.animate?.([
        {transform:'translate(0,0) scale(.35)',opacity:0},
        {transform:at+' scale(1.09)',opacity:1,offset:.76},
        {transform:at+' scale(1)',opacity:1}
      ],{duration:230,delay:i*26,easing:'cubic-bezier(.2,.75,.25,1)',fill:'backwards'})
    })
    if(keyboard)enabled()[0]?.focus()
  }
  close()
  listen(trigger,'click',e=>panel.hidden?open(!e.detail):close())
  listen(doc,'pointerdown',e=>{if(!panel.hidden&&!panel.contains(e.target)&&!trigger.contains(e.target))close()})
  listen(doc,'focusin',e=>{if(!panel.hidden&&!panel.contains(e.target)&&e.target!==trigger)close()})
  listen(doc,'keydown',e=>{
    if(panel.hidden)return
    if(e.key==='Escape'){e.preventDefault();close(true);return}
    const d={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1}[e.key]
    if(!d)return
    const list=enabled()
    if(!list.length)return
    e.preventDefault();e.stopPropagation()
    list[(list.indexOf(doc.activeElement)+d+list.length)%list.length].focus()
  })
  listen(win,'blur',()=>close())
  return {open,close,destroy(){close();abort.abort()}}
}
