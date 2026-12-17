// Pure deterministic control flow for Mauri 2D/3D. No imports.
// Usage:
//   const p = {type:'sequence',steps:[
//     {type:'action',id:'knock'},
//     {type:'wait',until:'open',timeout:3},
//     {type:'branch',when:'alarm',then:{type:'action',id:'flee'},else:{type:'action',id:'enter'}},
//     {type:'loop',while:'patrol',max:2,body:{type:'action',id:'walk'}},
//   ]}
//   let r = advance(p, null, {}); r = advance(p, r.snapshot, {open:true}); interrupt(r.snapshot)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const TERMINAL = new Set(['done', 'failed', 'interrupted', 'budget'])
const DEFAULT_BUDGET = 64

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  if (UNSAFE.has(key)) throw new Error('Unsafe ' + label + ' "' + key + '"')
  return key
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function copyFacts(raw) {
  plain(raw, 'facts')
  const out = Object.create(null)
  for (const key of Object.keys(raw).sort()) {
    keyName(key, 'facts key')
    if (typeof raw[key] !== 'boolean') {
      throw new TypeError('facts.' + key + ' must be boolean')
    }
    if (raw[key] === true) out[key] = true
  }
  return out
}

function factTrue(facts, key) {
  return facts[key] === true
}

function compileNode(node, path, ops, ancestors) {
  plain(node, path)
  if (ancestors.has(node)) throw new RangeError(path + ' contains a cyclic reference')
  const type = node.type
  if (typeof type !== 'string') throw new TypeError(path + '.type must be a string')

  if (type === 'action') {
    ops.push({op: 'emit', id: keyName(node.id, path + '.id')})
    return
  }

  if (type === 'wait') {
    ops.push({
      op: 'wait',
      until: keyName(node.until, path + '.until'),
      timeout: nonNegInt(node.timeout, path + '.timeout'),
    })
    return
  }

  if (type === 'sequence') {
    if (!Array.isArray(node.steps) || node.steps.length === 0) {
      throw new TypeError(path + '.steps must be a non-empty array')
    }
    ancestors.add(node)
    for (let i = 0; i < node.steps.length; i++) {
      compileNode(node.steps[i], path + '.steps[' + i + ']', ops, ancestors)
    }
    ancestors.delete(node)
    return
  }

  if (type === 'branch') {
    const when = keyName(node.when, path + '.when')
    plain(node.then, path + '.then')
    if (node.else !== undefined) plain(node.else, path + '.else')
    ancestors.add(node)
    const jz = {op: 'jz', when, else: -1}
    ops.push(jz)
    compileNode(node.then, path + '.then', ops, ancestors)
    const jmp = {op: 'jmp', to: -1}
    ops.push(jmp)
    jz.else = ops.length
    if (node.else !== undefined) {
      compileNode(node.else, path + '.else', ops, ancestors)
    }
    jmp.to = ops.length
    ancestors.delete(node)
    return
  }

  if (type === 'loop') {
    const whileKey = keyName(node.while, path + '.while')
    const max = posInt(node.max, path + '.max')
    plain(node.body, path + '.body')
    ancestors.add(node)
    const head = ops.length
    const loop = {op: 'loop', while: whileKey, max, end: -1, slot: String(head)}
    ops.push(loop)
    compileNode(node.body, path + '.body', ops, ancestors)
    ops.push({op: 'jmp', to: head})
    loop.end = ops.length
    ancestors.delete(node)
    return
  }

  throw new TypeError(path + '.type must be action, wait, sequence, branch, or loop')
}

function compileProgram(program) {
  const root = plain(program, 'program')
  let budget = DEFAULT_BUDGET
  if (root.budget !== undefined) budget = posInt(root.budget, 'program.budget')
  const ops = []
  compileNode(root, 'program', ops, new Set())
  if (ops.length === 0) throw new TypeError('program compiles to no operations')
  return {ops, budget}
}

function freshSnapshot() {
  return {
    status: 'ready',
    ip: 0,
    steps: 0,
    waitLeft: null,
    waitUntil: null,
    loops: {},
    reason: null,
  }
}

function copyLoops(src) {
  const out = {}
  for (const key of Object.keys(src).sort()) {
    out[key] = nonNegInt(src[key], 'snapshot.loops.' + key)
  }
  return out
}

function parseSnapshot(raw) {
  if (raw == null) return freshSnapshot()
  const s = plain(raw, 'snapshot')
  const status = s.status
  if (
    status !== 'ready' &&
    status !== 'waiting' &&
    status !== 'done' &&
    status !== 'failed' &&
    status !== 'interrupted' &&
    status !== 'budget'
  ) {
    throw new TypeError('snapshot.status is invalid')
  }
  const ip = nonNegInt(s.ip, 'snapshot.ip')
  const steps = nonNegInt(s.steps, 'snapshot.steps')
  let waitLeft = null
  let waitUntil = null
  if (s.waitLeft != null || s.waitUntil != null) {
    waitLeft = nonNegInt(s.waitLeft, 'snapshot.waitLeft')
    waitUntil = keyName(s.waitUntil, 'snapshot.waitUntil')
  }
  if (status === 'waiting' && (waitLeft == null || waitUntil == null)) {
    throw new TypeError('waiting snapshot requires waitLeft and waitUntil')
  }
  let reason = null
  if (s.reason != null) {
    if (typeof s.reason !== 'string') throw new TypeError('snapshot.reason must be a string')
    reason = s.reason
  }
  const loops = s.loops == null ? {} : copyLoops(plain(s.loops, 'snapshot.loops'))
  return {status, ip, steps, waitLeft, waitUntil, loops, reason}
}

function publicSnapshot(s) {
  const out = {
    status: s.status,
    ip: s.ip,
    steps: s.steps,
    waitLeft: s.waitLeft,
    waitUntil: s.waitUntil,
    loops: copyLoops(s.loops),
    reason: s.reason,
  }
  return out
}

function resultOf(snap, actions) {
  return {status: snap.status, snapshot: publicSnapshot(snap), actions: actions.slice()}
}

/** Mark a flow snapshot interrupted without mutating the caller value. */
export function interrupt(snapshot) {
  const s = parseSnapshot(snapshot)
  if (s.status === 'interrupted') return publicSnapshot(s)
  if (TERMINAL.has(s.status) && s.status !== 'interrupted') {
    throw new RangeError('cannot interrupt a ' + s.status + ' snapshot')
  }
  s.status = 'interrupted'
  s.reason = 'interrupt'
  s.waitLeft = null
  s.waitUntil = null
  return publicSnapshot(s)
}

/**
 * Compile program and advance one bounded tick against facts.
 * Instant ops (emit/branch/loop/jmp) run until wait, terminal, or budget.
 */
export function advance(program, snapshot, facts) {
  const {ops, budget} = compileProgram(program)
  const world = copyFacts(facts)
  const state = parseSnapshot(snapshot)
  const actions = []

  if (TERMINAL.has(state.status)) {
    return resultOf(state, actions)
  }

  if (state.status === 'waiting') {
    if (factTrue(world, state.waitUntil)) {
      state.status = 'ready'
      state.waitLeft = null
      state.waitUntil = null
    } else if (state.waitLeft <= 0) {
      state.status = 'failed'
      state.reason = 'timeout'
      state.waitLeft = null
      state.waitUntil = null
      return resultOf(state, actions)
    } else {
      state.waitLeft -= 1
      if (state.waitLeft === 0 && !factTrue(world, state.waitUntil)) {
        state.status = 'failed'
        state.reason = 'timeout'
        state.waitLeft = null
        state.waitUntil = null
        return resultOf(state, actions)
      }
      return resultOf(state, actions)
    }
  }

  while (state.ip < ops.length) {
    if (state.steps >= budget) {
      state.status = 'budget'
      state.reason = 'budget'
      return resultOf(state, actions)
    }

    const op = ops[state.ip]
    state.steps += 1

    if (op.op === 'emit') {
      actions.push(op.id)
      state.ip += 1
      continue
    }

    if (op.op === 'wait') {
      if (factTrue(world, op.until)) {
        state.ip += 1
        continue
      }
      if (op.timeout === 0) {
        state.status = 'failed'
        state.reason = 'timeout'
        state.ip += 1
        return resultOf(state, actions)
      }
      state.status = 'waiting'
      state.waitUntil = op.until
      state.waitLeft = op.timeout
      state.ip += 1
      return resultOf(state, actions)
    }

    if (op.op === 'jz') {
      if (factTrue(world, op.when)) state.ip += 1
      else state.ip = op.else
      continue
    }

    if (op.op === 'jmp') {
      state.ip = op.to
      continue
    }

    if (op.op === 'loop') {
      const count = state.loops[op.slot] || 0
      if (!factTrue(world, op.while) || count >= op.max) {
        state.loops[op.slot] = 0
        state.ip = op.end
        continue
      }
      state.loops[op.slot] = count + 1
      state.ip += 1
      continue
    }

    throw new Error('unknown op')
  }

  state.status = 'done'
  state.reason = null
  state.waitLeft = null
  state.waitUntil = null
  return resultOf(state, actions)
}

export default advance
