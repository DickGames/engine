// The loader must check active() immediately before installing its result.
// A released slot can be reassigned while an earlier fetch is still in flight.
export function createAppearancePool({capacity, load, release}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid capacity')
  const free = Array.from({length:capacity}, (_,i)=>capacity-1-i)
  const entries = new Map()
  return { acquire(key) {
    let entry = entries.get(key)
    if (!entry) {
      if (!free.length) throw new RangeError('Appearance pool full')
      entry = {slot:free.pop(), refs:0}
      entries.set(key,entry)
      const active = () => entries.get(key) === entry
      const check = () => { if (!active()) throw new DOMException('Released appearance','AbortError') }
      entry.ready = Promise.resolve().then(() => {
        check()
        return load(key,entry.slot,active)
      }).then(id => { check(); return id })
    }
    entry.refs++
    let held = true
    return {ready:entry.ready, release() {
      if (!held) return
      held = false
      if (--entry.refs) return
      entries.delete(key)
      release(entry.slot)
      free.push(entry.slot)
    }}
  }}
}

// Count a resident model once even if many outfits reference it. Frame counters
// belong to the entire model, including any uses outside the supplied roster.
export function appearanceCosts({models}, actors) {
  if(!Array.isArray(actors)) throw new TypeError("Expected an array of actors")
  const owners = new Map()
  for (const parts of actors) {
    if(!Array.isArray(parts)||!parts.length) throw new TypeError("Expected model keys for each actor")
    for (const key of new Set(parts)) {
      if(typeof key !== 'string') throw new TypeError('Expected a renderer model key')
      owners.set(key,(owners.get(key)||0)+1)
    }
  }
  const pass=()=>({entities:0,instances:0,draws:0,triangles:0})
  const empty=()=>({models:0,vertexBytes:0,indexBytes:0,materialTextureBytes:0,
    residentBytes:0,skinJoints:0,palettes:0,paletteUploadBytes:0,forward:pass(),shadow:pass()})
  const total=empty(),shared=empty(),missing=[]
  function add(target,source,keys){
    for(const k of keys){
      const n=source[k]
      if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(target[k]+n))
        throw new RangeError('Invalid or missing renderer counter: '+k)
      target[k]+=n
    }
  }
  for(const [key,count] of owners){
    if(!Object.hasOwn(models,key)){missing.push(key);continue}
    const model=models[key],frame=model.frame
    for(const out of count>1?[total,shared]:[total]){
      out.models++
      add(out,model,['vertexBytes','indexBytes','materialTextureBytes','skinJoints'])
      add(out,frame,['palettes','paletteUploadBytes'])
      for(const pass of ['forward','shadow'])add(out[pass],frame[pass],Object.keys(out[pass]))
      out.residentBytes=out.vertexBytes+out.indexBytes+out.materialTextureBytes
      if(!Number.isSafeInteger(out.residentBytes))throw new RangeError('Resident byte total overflow')
    }
  }
  return {actors:actors.length,total,shared,missing,complete:missing.length===0}
}
