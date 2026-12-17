// Timed modifiers + optional derived formulas for Mauri gameplay stats. No imports.
// Usage: const s=createStats({str:5},{atk:{base:1,terms:{str:2},min:0}}); s.add({id:'b',stat:'str',amount:3,op:'add',duration:10}); s.value('atk')

const OPS = new Set(['add', 'multiply', 'set'])
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || !key) throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(key)) throw new Error('Unsafe key "' + key + '"')
  return key
}

function copyBase(src) {
  plain(src, 'base')
  const out = Object.create(null)
  for (const key of Object.keys(src)) {
    keyName(key, 'stat')
    out[key] = finite(src[key], 'base.' + key)
  }
  return out
}

function copyFormulas(src, baseKeys) {
  if (src == null) return Object.create(null)
  plain(src, 'formulas')
  const map = Object.create(null)
  const names = Object.keys(src)
  for (const name of names) {
    keyName(name, 'formula')
    if (Object.prototype.hasOwnProperty.call(baseKeys, name)) {
      throw new Error('Formula "' + name + '" overlaps base')
    }
    const raw = plain(src[name], 'formulas.' + name)
    const termsIn = plain(raw.terms, 'formulas.' + name + '.terms')
    const terms = Object.create(null)
    for (const dep of Object.keys(termsIn)) {
      keyName(dep, 'term')
      terms[dep] = finite(termsIn[dep], 'formulas.' + name + '.terms.' + dep)
    }
    const formula = {base: finite(raw.base, 'formulas.' + name + '.base'), terms}
    if (raw.min !== undefined) formula.min = finite(raw.min, 'formulas.' + name + '.min')
    if (raw.max !== undefined) formula.max = finite(raw.max, 'formulas.' + name + '.max')
    if (formula.min !== undefined && formula.max !== undefined && formula.min > formula.max) {
      throw new RangeError('formulas.' + name + ' min > max')
    }
    map[name] = formula
  }
  topo(names, map, baseKeys)
  return map
}

function topo(names, map, baseKeys) {
  const visiting = new Set()
  const done = new Set()
  function visit(name, stack) {
    if (done.has(name)) return
    if (visiting.has(name)) throw new Error('Formula cycle: ' + stack.concat(name).join(' -> '))
    visiting.add(name)
    for (const dep of Object.keys(map[name].terms)) {
      if (Object.prototype.hasOwnProperty.call(map, dep)) visit(dep, stack.concat(name))
      else if (!Object.prototype.hasOwnProperty.call(baseKeys, dep)) {
        throw new Error('Unknown term "' + dep + '" in "' + name + '"')
      }
    }
    visiting.delete(name)
    done.add(name)
  }
  for (const name of names) visit(name, [])
}

function modKey(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function applyOp(value, op, amount) {
  if (op === 'add') return value + amount
  if (op === 'multiply') return value * amount
  return amount
}

function clamp(value, formula) {
  let v = value
  if (formula.min !== undefined && v < formula.min) v = formula.min
  if (formula.max !== undefined && v > formula.max) v = formula.max
  return v
}

function cloneMod(m) {
  const out = {
    id: m.id,
    stat: m.stat,
    amount: m.amount,
    op: m.op,
    priority: m.priority,
  }
  if (m.expires !== undefined) out.expires = m.expires
  if (m.duration !== undefined) out.duration = m.duration
  if (m.source !== undefined) out.source = m.source
  return out
}

export function createStats(baseInput, formulasInput) {
  const base = copyBase(baseInput)
  const formulas = copyFormulas(formulasInput, base)
  let modifiers = []
  let time = 0

  function known(stat) {
    return Object.prototype.hasOwnProperty.call(base, stat) ||
      Object.prototype.hasOwnProperty.call(formulas, stat)
  }

  function activeMods(stat) {
    return modifiers.filter((m) => m.stat === stat).sort(modKey)
  }

  function resolve(stat, memo) {
    if (memo.has(stat)) return memo.get(stat)
    if (!known(stat)) throw new RangeError('Unknown stat "' + stat + '"')
    let value
    const formula = formulas[stat]
    if (formula) {
      value = formula.base
      for (const dep of Object.keys(formula.terms)) {
        value += formula.terms[dep] * resolve(dep, memo)
      }
      value = clamp(value, formula)
    } else {
      value = base[stat]
    }
    for (const m of activeMods(stat)) value = applyOp(value, m.op, m.amount)
    value = finite(value, 'stat.' + stat)
    memo.set(stat, value)
    return value
  }

  function value(stat) {
    keyName(stat, 'stat')
    return resolve(stat, new Map())
  }

  function add(input) {
    plain(input, 'modifier')
    const id = keyName(input.id, 'id')
    if (modifiers.some((m) => m.id === id)) throw new Error('Duplicate modifier id "' + id + '"')
    const stat = keyName(input.stat, 'stat')
    if (!known(stat)) throw new RangeError('Unknown stat "' + stat + '"')
    const amount = finite(input.amount, 'amount')
    if (typeof input.op !== 'string' || !OPS.has(input.op)) {
      throw new TypeError('Expected op "add"|"multiply"|"set"')
    }
    const priority = input.priority === undefined ? 0 : finite(input.priority, 'priority')
    const mod = {id, stat, amount, op: input.op, priority}
    if (input.duration !== undefined) {
      if (!Number.isInteger(input.duration) || input.duration <= 0) {
        throw new RangeError('Expected positive integer duration')
      }
      mod.duration = input.duration
      mod.expires = time + input.duration
    }
    if (input.source !== undefined) {
      if (typeof input.source !== 'string' || !input.source) {
        throw new TypeError('Expected non-empty source')
      }
      mod.source = input.source
    }
    modifiers.push(mod)
  }

  function remove(id) {
    keyName(id, 'id')
    const next = modifiers.filter((m) => m.id !== id)
    const removed = next.length !== modifiers.length
    modifiers = next
    return removed
  }

  function tick(n = 1) {
    if (!Number.isInteger(n) || n < 0) throw new RangeError('Expected non-negative integer ticks')
    if (n === 0) return
    time += n
    modifiers = modifiers.filter((m) => m.expires === undefined || m.expires > time)
  }

  function explain(stat) {
    keyName(stat, 'stat')
    if (!known(stat)) throw new RangeError('Unknown stat "' + stat + '"')
    const memo = new Map()
    const formula = formulas[stat]
    const mods = activeMods(stat)
    const explanation = {
      stat,
      kind: formula ? 'derived' : 'base',
      base: formula ? formula.base : base[stat],
      value: resolve(stat, memo),
      modifiers: mods.map((m) => {
        const row = {id: m.id, op: m.op, amount: m.amount, priority: m.priority}
        if (m.source !== undefined) row.source = m.source
        if (m.duration !== undefined) row.duration = m.duration
        return row
      }),
    }
    if (formula) {
      explanation.terms = Object.keys(formula.terms).map((dep) => {
        const weight = formula.terms[dep]
        const depValue = resolve(dep, memo)
        return {
          stat: dep,
          weight,
          value: depValue,
          contribution: finite(weight * depValue, 'contribution'),
        }
      })
      if (formula.min !== undefined) explanation.min = formula.min
      if (formula.max !== undefined) explanation.max = formula.max
    }
    return explanation
  }

  function snapshot() {
    return {
      time,
      modifiers: modifiers.map(cloneMod),
    }
  }

  function restore(snap) {
    plain(snap, 'snapshot')
    const t = finite(snap.time, 'snapshot.time')
    if (!Number.isInteger(t) || t < 0) throw new RangeError('Expected non-negative integer snapshot.time')
    if (!Array.isArray(snap.modifiers)) throw new TypeError('Expected snapshot.modifiers array')
    const next = []
    const seen = new Set()
    for (let i = 0; i < snap.modifiers.length; i++) {
      const raw = plain(snap.modifiers[i], 'snapshot.modifiers[' + i + ']')
      const id = keyName(raw.id, 'id')
      if (seen.has(id)) throw new Error('Duplicate modifier id "' + id + '"')
      seen.add(id)
      const stat = keyName(raw.stat, 'stat')
      if (!known(stat)) throw new RangeError('Unknown stat "' + stat + '"')
      if (typeof raw.op !== 'string' || !OPS.has(raw.op)) {
        throw new TypeError('Expected op "add"|"multiply"|"set"')
      }
      const mod = {
        id,
        stat,
        amount: finite(raw.amount, 'amount'),
        op: raw.op,
        priority: finite(raw.priority, 'priority'),
      }
      if (raw.expires !== undefined) {
        if (!Number.isInteger(raw.expires) || raw.expires < 0) {
          throw new RangeError('Expected non-negative integer expires')
        }
        mod.expires = raw.expires
      }
      if (raw.duration !== undefined) {
        if (!Number.isInteger(raw.duration) || raw.duration <= 0) {
          throw new RangeError('Expected positive integer duration')
        }
        mod.duration = raw.duration
      }
      if (raw.source !== undefined) {
        if (typeof raw.source !== 'string' || !raw.source) {
          throw new TypeError('Expected non-empty source')
        }
        mod.source = raw.source
      }
      if (mod.expires !== undefined && mod.expires <= t) continue
      next.push(mod)
    }
    time = t
    modifiers = next
  }

  return {value, add, remove, tick, explain, snapshot, restore}
}

export default createStats
