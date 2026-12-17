// Bundle-independent scene instance from flat expandScene records. No imports.

export function createInstance(scene, records, factories = {}) {
  if (!scene || typeof scene.group !== 'function') {
    throw new TypeError('Expected a createScene() object')
  }
  if (!Array.isArray(records)) throw new TypeError('Expected records array')
  if (factories == null || typeof factories !== 'object') {
    throw new TypeError('Expected factories object')
  }

  const byPath = new Map()
  const roots = []
  let disposed = false

  function rollback() {
    for (const root of roots) {
      try {
        if (root.alive) root.destroy()
      } catch {
        /* ignore */
      }
    }
    roots.length = 0
    byPath.clear()
  }

  try {
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]
      if (!rec || typeof rec !== 'object' || typeof rec.path !== 'string') {
        throw new TypeError('Expected record with path at index ' + i)
      }
      if (byPath.has(rec.path)) throw new Error('Duplicate path "' + rec.path + '"')

      const opts = {
        x: rec.x ?? 0,
        y: rec.y ?? 0,
        rotation: rec.rotation ?? 0,
        scaleX: rec.scaleX ?? 1,
        scaleY: rec.scaleY ?? 1,
        width: rec.width ?? 0,
        height: rec.height ?? 0,
        data: rec,
      }

      let node
      if (rec.parent == null) {
        node = scene.group(opts)
        roots.push(node)
      } else {
        const parent = byPath.get(rec.parent)
        if (!parent) throw new Error('Missing parent "' + rec.parent + '" for "' + rec.path + '"')
        node = parent.group(opts)
      }
      byPath.set(rec.path, node)

      const components = rec.components
      if (components && typeof components === 'object') {
        const names = Object.keys(components)
        for (let c = 0; c < names.length; c++) {
          const name = names[c]
          const factory = factories[name]
          if (typeof factory !== 'function') {
            throw new Error('Unknown component "' + name + '" at "' + rec.path + '"')
          }
          const release = factory(node, components[name])
          if (typeof release === 'function') node.subscribe(release)
        }
      }
    }
  } catch (error) {
    rollback()
    throw error
  }

  function walkVisible(node, parentOpacity, fn) {
    const data = node.data
    if (!data || data.visible === false) return
    const opacity = parentOpacity * (data.opacity ?? 1)
    fn(node, opacity, data.path)
    const kids = node.children
    for (let i = 0; i < kids.length; i++) walkVisible(kids[i], opacity, fn)
  }

  return {
    find(path) {
      if (disposed) return null
      const node = byPath.get(path)
      return node && node.alive ? node : null
    },
    tagged(tag) {
      if (disposed) return []
      const out = []
      for (const node of byPath.values()) {
        if (!node.alive) continue
        const tags = node.data?.tags
        if (tags && tags.includes(tag)) out.push(node)
      }
      return out
    },
    visit(fn) {
      if (disposed) return
      if (typeof fn !== 'function') throw new TypeError('Expected visit function')
      for (let i = 0; i < roots.length; i++) {
        const root = roots[i]
        if (root.alive) walkVisible(root, 1, fn)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (let i = 0; i < roots.length; i++) {
        const root = roots[i]
        if (root.alive) root.destroy()
      }
      roots.length = 0
      byPath.clear()
    },
  }
}

export default createInstance
