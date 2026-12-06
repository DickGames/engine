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
