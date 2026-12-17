// Pure deterministic render-pass planner + runner for Mauri 2D/3D. No imports.
// Usage:
//   const plan = planPasses(
//     [{ id: 'shade', reads: ['depth'], writes: ['color'], requires: ['lit'] }],
//     ['lit'],
//     ['depth'],
//   )
//   const out = runPasses(plan, { depth: d }, {
//     shade(inputs) { return { color: paint(inputs.depth) } },
//   })

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function keyName(value, label) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(label + ' must be a non-empty string')
  }
  if (UNSAFE.has(value)) throw new TypeError(label + ' has unsafe name "' + value + '"')
  return value
}

function copyNames(raw, label) {
  if (!Array.isArray(raw)) throw new TypeError(label + ' must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const name = keyName(raw[i], label + '[' + i + ']')
    if (seen.has(name)) throw new Error('duplicate ' + label + ' "' + name + '"')
    seen.add(name)
    out.push(name)
  }
  return out
}

function copyNameList(raw, label) {
  if (raw === undefined) return []
  return copyNames(raw, label)
}

function parsePass(raw, label) {
  if (!isPlain(raw)) throw new TypeError(label + ' must be a plain object')
  const id = keyName(raw.id, label + '.id')
  const reads = copyNames(raw.reads, label + '.reads')
  const writes = copyNames(raw.writes, label + '.writes')
  const requires = copyNameList(raw.requires, label + '.requires')
  const readSet = new Set(reads)
  for (const w of writes) {
    if (readSet.has(w)) throw new Error('feedback on "' + w + '" in pass "' + id + '"')
  }
  const pass = { id, reads, writes, requires }
  if (raw.fallback !== undefined) {
    pass.fallback = parsePass(raw.fallback, label + '.fallback')
  }
  return pass
}

function capabilitySet(capabilities) {
  if (capabilities === undefined) return new Set()
  if (!Array.isArray(capabilities)) throw new TypeError('capabilities must be an array')
  const set = new Set()
  for (let i = 0; i < capabilities.length; i++) {
    set.add(keyName(capabilities[i], 'capabilities[' + i + ']'))
  }
  return set
}

function supported(pass, caps) {
  for (const req of pass.requires) {
    if (!caps.has(req)) return false
  }
  return true
}

function resolvePass(pass, caps) {
  if (supported(pass, caps)) {
    return {
      id: pass.id,
      reads: pass.reads.slice(),
      writes: pass.writes.slice(),
      requires: pass.requires.slice(),
    }
  }
  if (!pass.fallback) {
    throw new Error('unsupported capability for pass "' + pass.id + '"')
  }
  return resolvePass(pass.fallback, caps)
}

function insertReady(ready, id) {
  let i = 0
  while (i < ready.length && ready[i] < id) i++
  ready.splice(i, 0, id)
}

/**
 * Resolve capability fallbacks, then topologically order passes by resource edges.
 * Rejects cycles, duplicate outputs, missing inputs, unsupported capabilities, and feedback.
 */
export function planPasses(passes, capabilities = [], external = []) {
  if (!Array.isArray(passes)) throw new TypeError('passes must be an array')
  const caps = capabilitySet(capabilities)
  const externals = copyNames(external, 'external')
  const externalSet = new Set(externals)

  const resolved = []
  const seenIds = new Set()
  for (let i = 0; i < passes.length; i++) {
    const parsed = parsePass(passes[i], 'passes[' + i + ']')
    const pass = resolvePass(parsed, caps)
    if (seenIds.has(pass.id)) throw new Error('duplicate pass id "' + pass.id + '"')
    seenIds.add(pass.id)
    resolved.push(pass)
  }

  const producer = new Map()
  for (const pass of resolved) {
    for (const name of pass.writes) {
      if (producer.has(name)) {
        throw new Error(
          'duplicate output "' + name + '" from "' + producer.get(name) + '" and "' + pass.id + '"',
        )
      }
      producer.set(name, pass.id)
    }
  }

  for (const pass of resolved) {
    for (const name of pass.reads) {
      if (!externalSet.has(name) && !producer.has(name)) {
        throw new Error('missing input "' + name + '" for pass "' + pass.id + '"')
      }
    }
  }

  const byId = new Map(resolved.map((p) => [p.id, p]))
  const indeg = new Map(resolved.map((p) => [p.id, 0]))
  const outs = new Map(resolved.map((p) => [p.id, []]))

  for (const pass of resolved) {
    const deps = new Set()
    for (const name of pass.reads) {
      const src = producer.get(name)
      if (src && src !== pass.id) deps.add(src)
    }
    for (const src of deps) {
      outs.get(src).push(pass.id)
      indeg.set(pass.id, indeg.get(pass.id) + 1)
    }
  }

  for (const [, list] of outs) list.sort()

  const ready = []
  for (const pass of resolved) {
    if (indeg.get(pass.id) === 0) insertReady(ready, pass.id)
  }

  const order = []
  while (ready.length > 0) {
    const id = ready.shift()
    order.push(id)
    for (const succ of outs.get(id)) {
      const left = indeg.get(succ) - 1
      indeg.set(succ, left)
      if (left === 0) insertReady(ready, succ)
    }
  }
  if (order.length !== resolved.length) throw new Error('cycle in pass dependencies')

  const produced = [...producer.keys()].sort()
  const passList = order.map((id) => {
    const p = byId.get(id)
    return {
      id: p.id,
      reads: p.reads.slice(),
      writes: p.writes.slice(),
      requires: p.requires.slice(),
    }
  })

  return {
    order: order.slice(),
    passes: passList,
    external: externals.slice().sort(),
    produced,
  }
}

function disposeValue(value) {
  if (value != null && typeof value.dispose === 'function') {
    try {
      value.dispose()
    } catch {
      /* ignore dispose errors during cleanup */
    }
  }
}

function requirePlan(plan) {
  if (!isPlain(plan)) throw new TypeError('plan must be a plain object')
  if (!Array.isArray(plan.order)) throw new TypeError('plan.order must be an array')
  if (!Array.isArray(plan.passes)) throw new TypeError('plan.passes must be an array')
  if (!Array.isArray(plan.external)) throw new TypeError('plan.external must be an array')
  if (!Array.isArray(plan.produced)) throw new TypeError('plan.produced must be an array')
  if (plan.order.length !== plan.passes.length) {
    throw new TypeError('plan.order and plan.passes length mismatch')
  }
  const byId = new Map()
  for (let i = 0; i < plan.passes.length; i++) {
    const raw = plan.passes[i]
    if (!isPlain(raw)) throw new TypeError('plan.passes[' + i + '] must be a plain object')
    const id = keyName(raw.id, 'plan.passes[' + i + '].id')
    if (id !== plan.order[i]) {
      throw new TypeError('plan.order[' + i + '] must match plan.passes[' + i + '].id')
    }
    byId.set(id, {
      id,
      reads: copyNames(raw.reads, 'plan.passes[' + i + '].reads'),
      writes: copyNames(raw.writes, 'plan.passes[' + i + '].writes'),
    })
  }
  return {
    order: plan.order.slice(),
    byId,
    external: copyNames(plan.external, 'plan.external'),
    produced: new Set(copyNames(plan.produced, 'plan.produced')),
  }
}

/**
 * Execute a planned pass list. Handlers map pass id → (inputs) => writes.
 * On failure, disposes intermediate resources created during this run.
 */
export function runPasses(plan, resources, handlers) {
  const compiled = requirePlan(plan)
  if (!isPlain(resources)) throw new TypeError('resources must be a plain object')
  if (!isPlain(handlers)) throw new TypeError('handlers must be a plain object')

  const bag = Object.create(null)
  for (const name of compiled.external) {
    if (!Object.prototype.hasOwnProperty.call(resources, name)) {
      throw new Error('missing resource "' + name + '"')
    }
    bag[name] = resources[name]
  }

  const created = []
  try {
    for (const id of compiled.order) {
      const pass = compiled.byId.get(id)
      const handler = handlers[id]
      if (typeof handler !== 'function') {
        throw new TypeError('missing handler for pass "' + id + '"')
      }
      const inputs = Object.create(null)
      for (const name of pass.reads) {
        if (!Object.prototype.hasOwnProperty.call(bag, name)) {
          throw new Error('missing resource "' + name + '" for pass "' + id + '"')
        }
        inputs[name] = bag[name]
      }
      const writes = handler(inputs)
      if (!isPlain(writes)) {
        throw new TypeError('handler for "' + id + '" must return a plain object')
      }
      for (const name of pass.writes) {
        if (!Object.prototype.hasOwnProperty.call(writes, name)) {
          throw new Error('handler for "' + id + '" missing write "' + name + '"')
        }
        const value = writes[name]
        bag[name] = value
        if (compiled.produced.has(name)) created.push(value)
      }
    }
  } catch (err) {
    for (let i = created.length - 1; i >= 0; i--) disposeValue(created[i])
    throw err
  }

  const out = {}
  for (const key of Object.keys(bag).sort()) out[key] = bag[key]
  return out
}

export default { planPasses, runPasses }
