// Version-1 JSON snapshot of a live createScene() tree. No imports.
// Codecs: { [component]: { save(node, value)?, load(node, value)? } }.

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const LAYERS = new Set(['world', 'hud', 'modal'])

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertPlain(value, label) {
  if (!isPlainObject(value)) throw new TypeError('Expected ' + label + ' object')
  for (const key of Object.keys(value)) {
    if (UNSAFE.has(key)) throw new Error(label + ' has unsafe key "' + key + '"')
  }
  return value
}

function cloneJson(value, label, seen = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(label + ' must be finite JSON')
    return value === 0 ? 0 : value
  }
  if (typeof value !== 'object') throw new TypeError(label + ' must be JSON')
  if (seen.has(value)) throw new TypeError(label + ' has a cycle')
  seen.add(value)
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) out[i] = cloneJson(value[i], label + '[' + i + ']', seen)
    seen.delete(value)
    return out
  }
  assertPlain(value, label)
  const out = {}
  for (const key of Object.keys(value)) out[key] = cloneJson(value[key], label + '.' + key, seen)
  seen.delete(value)
  return out
}

function finite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Expected finite ' + label)
  }
  return value === 0 ? 0 : value
}

function requireLayer(layer, label) {
  if (typeof layer !== 'string' || !LAYERS.has(layer)) {
    throw new TypeError(label + ' must be "world", "hud", or "modal"')
  }
  return layer
}

function nodeId(node, data, used, seq) {
  let id = null
  if (data && typeof data.path === 'string' && data.path) id = data.path
  else if (data && typeof data.id === 'string' && data.id) id = data.id
  else id = 'n' + seq.value++
  if (used.has(id)) throw new Error('Duplicate node id "' + id + '"')
  used.add(id)
  return id
}

function captureTags(data) {
  if (!data || !Array.isArray(data.tags)) return []
  return data.tags.map((t, i) => {
    if (typeof t !== 'string') throw new TypeError('tags[' + i + '] must be a string')
    return t
  })
}

function captureMetadata(data) {
  if (!data || typeof data !== 'object') return null
  if (!Object.prototype.hasOwnProperty.call(data, 'metadata')) return null
  const meta = data.metadata
  if (meta == null) return null
  return cloneJson(meta, 'metadata')
}

function captureComponents(node, data, codecs) {
  const src = data && data.components
  if (src == null) return {}
  assertPlain(src, 'components')
  const out = {}
  for (const name of Object.keys(src)) {
    const value = src[name]
    const codec = codecs[name]
    if (codec && typeof codec.save === 'function') {
      out[name] = cloneJson(codec.save(node, value), 'components.' + name)
    } else {
      out[name] = cloneJson(value, 'components.' + name)
    }
  }
  return out
}

function walkCapture(node, parentId, nodes, used, seq, codecs) {
  if (!node || !node.alive) return
  const data = node.data
  const id = nodeId(node, data, used, seq)
  nodes.push({
    id,
    parent: parentId,
    layer: requireLayer(node.layer, 'layer'),
    x: finite(node.x, 'x'),
    y: finite(node.y, 'y'),
    rotation: finite(node.rotation, 'rotation'),
    scaleX: finite(node.scaleX, 'scaleX'),
    scaleY: finite(node.scaleY, 'scaleY'),
    width: finite(node.width, 'width'),
    height: finite(node.height, 'height'),
    visible: data && data.visible === false ? false : true,
    opacity: data && data.opacity != null ? finite(data.opacity, 'opacity') : 1,
    tags: captureTags(data),
    metadata: captureMetadata(data),
    components: captureComponents(node, data, codecs),
  })
  const kids = node.children
  for (let i = 0; i < kids.length; i++) walkCapture(kids[i], id, nodes, used, seq, codecs)
}

export function captureScene(scene, codecs = {}) {
  if (!scene || !scene.root || typeof scene.group !== 'function') {
    throw new TypeError('Expected a createScene() object')
  }
  if (codecs == null || typeof codecs !== 'object') throw new TypeError('Expected codecs object')
  const nodes = []
  const used = new Set()
  const seq = {value: 0}
  const kids = scene.root.children
  for (let i = 0; i < kids.length; i++) walkCapture(kids[i], null, nodes, used, seq, codecs)
  return {version: 1, nodes}
}

function readTags(tags, label) {
  if (tags == null) return []
  if (!Array.isArray(tags)) throw new TypeError(label + ' must be an array of strings')
  return tags.map((t, i) => {
    if (typeof t !== 'string') throw new TypeError(label + '[' + i + '] must be a string')
    return t
  })
}

function validateSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) throw new TypeError('Expected snapshot object')
  if (snapshot.version !== 1) throw new Error('snapshot.version must be 1')
  if (!Array.isArray(snapshot.nodes)) throw new TypeError('snapshot.nodes must be an array')
  const byId = new Map()
  for (let i = 0; i < snapshot.nodes.length; i++) {
    const rec = snapshot.nodes[i]
    if (!isPlainObject(rec)) throw new TypeError('nodes[' + i + '] must be an object')
    if (typeof rec.id !== 'string' || !rec.id) throw new TypeError('nodes[' + i + '].id must be a string')
    if (byId.has(rec.id)) throw new Error('Duplicate node id "' + rec.id + '"')
    if (rec.parent != null && typeof rec.parent !== 'string') {
      throw new TypeError('nodes[' + i + '].parent must be a string or null')
    }
    requireLayer(rec.layer, 'nodes[' + i + '].layer')
    finite(rec.x, 'nodes[' + i + '].x')
    finite(rec.y, 'nodes[' + i + '].y')
    finite(rec.rotation, 'nodes[' + i + '].rotation')
    finite(rec.scaleX, 'nodes[' + i + '].scaleX')
    finite(rec.scaleY, 'nodes[' + i + '].scaleY')
    finite(rec.width, 'nodes[' + i + '].width')
    finite(rec.height, 'nodes[' + i + '].height')
    if (typeof rec.visible !== 'boolean') throw new TypeError('nodes[' + i + '].visible must be boolean')
    const opacity = finite(rec.opacity, 'nodes[' + i + '].opacity')
    if (opacity < 0 || opacity > 1) throw new RangeError('nodes[' + i + '].opacity must be between 0 and 1')
    readTags(rec.tags, 'nodes[' + i + '].tags')
    if (rec.metadata != null) cloneJson(rec.metadata, 'nodes[' + i + '].metadata')
    if (rec.components != null) {
      assertPlain(rec.components, 'nodes[' + i + '].components')
      for (const name of Object.keys(rec.components)) {
        cloneJson(rec.components[name], 'nodes[' + i + '].components.' + name)
      }
    }
    byId.set(rec.id, rec)
  }
  for (const rec of byId.values()) {
    if (rec.parent == null) continue
    if (!byId.has(rec.parent)) throw new Error('Missing parent "' + rec.parent + '" for "' + rec.id + '"')
    const seen = new Set()
    for (let cur = rec; cur; cur = cur.parent != null ? byId.get(cur.parent) : null) {
      if (seen.has(cur.id)) throw new Error('Cycle in snapshot at "' + cur.id + '"')
      seen.add(cur.id)
    }
  }
}

function applyComponents(node, components, codecs) {
  const src = components && typeof components === 'object' ? components : {}
  const names = Object.keys(src)
  const bag = {}
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const value = cloneJson(src[name], 'components.' + name)
    bag[name] = value
    const codec = codecs[name]
    if (codec && typeof codec.load === 'function') {
      const release = codec.load(node, value)
      if (typeof release === 'function') node.subscribe(release)
    }
  }
  node.data.components = bag
}

export function restoreScene(snapshot, createScene, codecs = {}) {
  if (typeof createScene !== 'function') throw new TypeError('Expected createScene function')
  if (codecs == null || typeof codecs !== 'object') throw new TypeError('Expected codecs object')
  validateSnapshot(snapshot)

  const scene = createScene()
  const byId = new Map()
  const pending = snapshot.nodes.slice()
  try {
    while (pending.length) {
      let progress = false
      for (let i = 0; i < pending.length; ) {
        const rec = pending[i]
        if (rec.parent != null && !byId.has(rec.parent)) {
          i++
          continue
        }
        const opts = {
          layer: rec.layer,
          x: rec.x,
          y: rec.y,
          rotation: rec.rotation,
          scaleX: rec.scaleX,
          scaleY: rec.scaleY,
          width: rec.width,
          height: rec.height,
        }
        const slash = rec.id.lastIndexOf('/')
        const localId = slash >= 0 ? rec.id.slice(slash + 1) : rec.id
        const data = {
          path: rec.id,
          parent: rec.parent,
          id: localId,
          visible: rec.visible,
          opacity: rec.opacity,
          tags: readTags(rec.tags, 'tags'),
          components: {},
        }
        if (rec.metadata != null) data.metadata = cloneJson(rec.metadata, 'metadata')
        opts.data = data

        let node
        if (rec.parent == null) node = scene.group(opts)
        else node = byId.get(rec.parent).group(opts)
        byId.set(rec.id, node)
        applyComponents(node, rec.components, codecs)
        pending.splice(i, 1)
        progress = true
      }
      if (!progress) throw new Error('Missing parent or cycle in snapshot')
    }
    return scene
  } catch (error) {
    try {
      scene.destroy()
    } catch {
      /* ignore */
    }
    throw error
  }
}
