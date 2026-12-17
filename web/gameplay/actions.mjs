// Pure action plans: nested sequence/parallel, exclusive locks, deterministic ticks.
// Usage: const a = createActions(); a.start('u', {action:'walk', ticks:2, locks:['door']}); a.tick();

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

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
}

function requireActor(actor) {
  if (typeof actor !== 'string' || actor === '') throw new TypeError('Expected non-empty actor string')
  if (UNSAFE.has(actor)) throw new Error('Unsafe actor id')
  return actor
}

function parseLocks(raw, label) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new TypeError('Expected ' + label + ' locks array')
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const lock = raw[i]
    if (typeof lock !== 'string' || lock === '') {
      throw new TypeError('Expected non-empty lock string at ' + label + '[' + i + ']')
    }
    if (UNSAFE.has(lock)) throw new Error('Unsafe lock id')
    if (!out.includes(lock)) out.push(lock)
  }
  return out.sort()
}

function planToJson(plan) {
  if (plan.kind === 'leaf') {
    const node = {action: plan.action, ticks: plan.ticks}
    if (plan.locks.length) node.locks = plan.locks.slice()
    return node
  }
  if (plan.kind === 'sequence') return {sequence: plan.steps.map(planToJson)}
  return {parallel: plan.branches.map(planToJson)}
}

function parsePlan(raw, label = 'plan') {
  assertPlain(raw, label)
  const keys = Object.keys(raw)
  const has = (k) => keys.includes(k)
  const only = (allowed) => {
    for (const k of keys) {
      if (!allowed.includes(k)) throw new TypeError(label + ' has unknown field "' + k + '"')
    }
  }

  if (has('action')) {
    only(['action', 'ticks', 'locks'])
    if (has('sequence') || has('parallel')) throw new TypeError(label + ' cannot mix action with composite')
    const action = raw.action
    if (typeof action !== 'string' || action === '') {
      throw new TypeError('Expected non-empty action string')
    }
    const ticks = raw.ticks
    if (!Number.isInteger(ticks) || ticks < 1) throw new RangeError('Expected positive integer ticks')
    return {kind: 'leaf', action, ticks, locks: parseLocks(raw.locks, label)}
  }
  if (has('sequence')) {
    only(['sequence'])
    if (!Array.isArray(raw.sequence)) throw new TypeError('Expected sequence array')
    if (raw.sequence.length === 0) throw new RangeError('Expected non-empty sequence')
    return {
      kind: 'sequence',
      steps: raw.sequence.map((step, i) => parsePlan(step, label + '.sequence[' + i + ']')),
    }
  }
  if (has('parallel')) {
    only(['parallel'])
    if (!Array.isArray(raw.parallel)) throw new TypeError('Expected parallel array')
    if (raw.parallel.length === 0) throw new RangeError('Expected non-empty parallel')
    return {
      kind: 'parallel',
      branches: raw.parallel.map((step, i) => parsePlan(step, label + '.parallel[' + i + ']')),
    }
  }
  throw new TypeError(label + ' must be leaf, sequence, or parallel')
}

function eventOf(actor, action, type, tick) {
  return {actor, action, type, tick}
}

function createRuntime(plan) {
  if (plan.kind === 'leaf') {
    return {kind: 'leaf', action: plan.action, left: plan.ticks, locks: plan.locks.slice(), state: 'idle'}
  }
  if (plan.kind === 'sequence') {
    return {kind: 'sequence', steps: plan.steps, index: 0, child: null, delay: false, done: false}
  }
  return {
    kind: 'parallel',
    branches: plan.branches,
    children: plan.branches.map((b) => createRuntime(b)),
    done: false,
  }
}

function collectLeaves(node, out) {
  if (!node) return
  if (node.kind === 'leaf') {
    out.push(node)
    return
  }
  if (node.kind === 'sequence') {
    collectLeaves(node.child, out)
    return
  }
  for (const child of node.children) collectLeaves(child, out)
}

function serializeRuntime(node) {
  if (!node) return null
  if (node.kind === 'leaf') {
    return {kind: 'leaf', action: node.action, left: node.left, locks: node.locks.slice(), state: node.state}
  }
  if (node.kind === 'sequence') {
    return {
      kind: 'sequence',
      index: node.index,
      delay: node.delay,
      done: node.done,
      child: serializeRuntime(node.child),
    }
  }
  return {kind: 'parallel', done: node.done, children: node.children.map((c) => serializeRuntime(c))}
}

function deserializeRuntime(data) {
  if (data === null) return null
  if (data.kind === 'leaf') {
    if (
      typeof data.action !== 'string' ||
      !Number.isInteger(data.left) ||
      data.left < 0 ||
      !['idle', 'run', 'done', 'cancelled'].includes(data.state) ||
      !Array.isArray(data.locks)
    ) {
      throw new TypeError('Invalid leaf runtime in snapshot')
    }
    return {
      kind: 'leaf',
      action: data.action,
      left: data.left,
      locks: data.locks.map(String),
      state: data.state,
    }
  }
  if (data.kind === 'sequence') {
    return {
      kind: 'sequence',
      steps: null,
      index: data.index,
      delay: !!data.delay,
      done: !!data.done,
      child: deserializeRuntime(data.child),
    }
  }
  if (data.kind === 'parallel') {
    if (!Array.isArray(data.children)) throw new TypeError('Invalid parallel runtime in snapshot')
    return {
      kind: 'parallel',
      branches: null,
      done: !!data.done,
      children: data.children.map((c) => deserializeRuntime(c)),
    }
  }
  throw new TypeError('Invalid runtime node in snapshot')
}

function bindPlans(runtime, plan) {
  if (runtime.kind === 'leaf' || !plan) return
  if (runtime.kind === 'sequence') {
    runtime.steps = plan.steps
    if (runtime.child) bindPlans(runtime.child, plan.steps[runtime.index])
    return
  }
  runtime.branches = plan.branches
  for (let i = 0; i < runtime.children.length; i++) {
    bindPlans(runtime.children[i], plan.branches[i])
  }
}

function subtreeDone(node) {
  if (!node) return true
  if (node.kind === 'leaf') return node.state === 'done' || node.state === 'cancelled'
  if (node.kind === 'sequence') return node.done || (node.index >= node.steps.length && subtreeDone(node.child))
  return node.done || node.children.every(subtreeDone)
}

function gatherSequences(node, out = []) {
  if (!node) return out
  if (node.kind === 'sequence') {
    out.push(node)
    gatherSequences(node.child, out)
    return out
  }
  if (node.kind === 'parallel') {
    for (const child of node.children) gatherSequences(child, out)
  }
  return out
}

function cloneJson(value, label = 'value', seen = new Set()) {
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

export function createActions() {
  let tick = 0
  /** @type {Map<string, {root: object, plan: object}>} */
  const actors = new Map()
  /** @type {Map<string, string>} */
  const holders = new Map()
  /** @type {Map<string, Set<string>>} */
  const waiting = new Map()

  function sorted(list) {
    return list.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  }

  function waitOn(lock, actor) {
    let set = waiting.get(lock)
    if (!set) {
      set = new Set()
      waiting.set(lock, set)
    }
    set.add(actor)
  }

  function releaseWaiting(actor) {
    for (const set of waiting.values()) set.delete(actor)
  }

  function locksFree(locks) {
    for (const lock of locks) {
      if (holders.has(lock)) return false
    }
    return true
  }

  function actorIdle(root) {
    const leaves = []
    collectLeaves(root, leaves)
    if (leaves.length === 0) return true
    return leaves.every((l) => l.state === 'done' || l.state === 'cancelled')
  }

  function acquireLocks(actor, locks) {
    for (const lock of locks) holders.set(lock, actor)
  }

  function releaseLocks(actor, locks) {
    for (const lock of locks) {
      if (holders.get(lock) === actor) holders.delete(lock)
    }
  }

  function tryStartLeaf(actor, leaf, events) {
    if (leaf.state !== 'idle') return false
    if (!locksFree(leaf.locks)) {
      for (const lock of leaf.locks) waitOn(lock, actor)
      return false
    }
    acquireLocks(actor, leaf.locks)
    leaf.state = 'run'
    events.push(eventOf(actor, leaf.action, 'start', tick))
    return true
  }

  function decrementLeaf(leaf, actor, events) {
    if (leaf.state !== 'run') return
    leaf.left--
    if (leaf.left <= 0) {
      leaf.left = 0
      leaf.state = 'done'
      releaseLocks(actor, leaf.locks)
      events.push(eventOf(actor, leaf.action, 'finish', tick))
    }
  }

  function armSequence(seq) {
    if (seq.done || seq.delay) return
    if (seq.index >= seq.steps.length) {
      seq.done = true
      seq.child = null
      return
    }
    if (!seq.child) seq.child = createRuntime(seq.steps[seq.index])
  }

  function activateNode(actor, node, events, started) {
    if (!node || subtreeDone(node)) return
    if (node.kind === 'leaf') {
      if (tryStartLeaf(actor, node, events)) started.push({actor, leaf: node})
      return
    }
    if (node.kind === 'sequence') {
      if (node.delay) return
      armSequence(node)
      activateNode(actor, node.child, events, started)
      return
    }
    if (node.done) return
    for (const child of node.children) {
      if (!subtreeDone(child)) activateNode(actor, child, events, started)
    }
    node.done = node.children.every(subtreeDone)
  }

  function advanceComposites(node) {
    if (!node) return
    if (node.kind === 'leaf') return
    if (node.kind === 'sequence') {
      advanceComposites(node.child)
      if (node.child && subtreeDone(node.child) && !node.done) {
        node.child = null
        node.index++
        if (node.index < node.steps.length) node.delay = true
        else node.done = true
      }
      return
    }
    for (const child of node.children) advanceComposites(child)
    node.done = node.children.every(subtreeDone)
  }

  function decrementRunning(node, actor, events) {
    if (!node) return
    if (node.kind === 'leaf') {
      if (node.state !== 'run') return
      node.left--
      if (node.left <= 0) {
        node.left = 0
        node.state = 'done'
        releaseLocks(actor, node.locks)
        events.push(eventOf(actor, node.action, 'finish', tick))
      }
      return
    }
    if (node.kind === 'sequence') {
      decrementRunning(node.child, actor, events)
      return
    }
    for (const child of node.children) decrementRunning(child, actor, events)
  }

  function stepOnce(events) {
    tick++
    for (const actor of sorted([...actors.keys()])) {
      const root = actors.get(actor).root
      for (const seq of gatherSequences(root)) {
        if (seq.delay) {
          seq.delay = false
          armSequence(seq)
        }
      }
      decrementRunning(root, actor, events)
      advanceComposites(root)
    }

    for (;;) {
      const started = []
      for (const actor of sorted([...actors.keys()])) {
        activateNode(actor, actors.get(actor).root, events, started)
      }
      if (started.length === 0) break
      for (const {actor, leaf} of started) decrementLeaf(leaf, actor, events)
      for (const actor of sorted([...actors.keys()])) {
        advanceComposites(actors.get(actor).root)
      }
    }
  }

  function dropActor(actor, emitCancel, events) {
    const entry = actors.get(actor)
    if (!entry) return
    const leaves = []
    collectLeaves(entry.root, leaves)
    for (const leaf of leaves) {
      if (leaf.state === 'done' || leaf.state === 'cancelled') continue
      releaseLocks(actor, leaf.locks)
      if (emitCancel) events.push(eventOf(actor, leaf.action, 'cancel', tick))
      leaf.state = 'cancelled'
    }
    releaseWaiting(actor)
    actors.delete(actor)
  }

  function validateSnapshot(data) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new TypeError('Expected snapshot object')
    }
    assertPlain(data, 'snapshot')
    if (data.version !== 1) throw new RangeError('Unsupported snapshot version')
    if (!Number.isInteger(data.tick) || data.tick < 0) throw new TypeError('Invalid snapshot tick')
    assertPlain(data.locks, 'snapshot.locks')
    assertPlain(data.actors, 'snapshot.actors')
    if (!isPlainObject(data.plans)) throw new TypeError('Expected snapshot.plans object')
    const lockHeld = new Map()
    for (const lock of Object.keys(data.locks).sort()) {
      const owner = data.locks[lock]
      if (typeof owner !== 'string' || owner === '') throw new TypeError('Invalid lock owner')
      lockHeld.set(lock, owner)
    }
    const runLocks = new Map()
    for (const actor of Object.keys(data.actors).sort()) {
      requireActor(actor)
      const root = deserializeRuntime(data.actors[actor])
      const leaves = []
      collectLeaves(root, leaves)
      for (const leaf of leaves) {
        if (leaf.state !== 'run') continue
        for (const lock of leaf.locks) {
          if (runLocks.has(lock)) throw new Error('Snapshot lock conflict: ' + lock)
          runLocks.set(lock, actor)
          if (lockHeld.get(lock) !== actor) throw new Error('Snapshot lock mismatch for ' + lock)
        }
      }
    }
    for (const [lock, owner] of lockHeld) {
      if (runLocks.get(lock) !== owner) throw new Error('Snapshot orphan lock ' + lock)
    }
    return data
  }

  return {
    start(actor, plan) {
      actor = requireActor(actor)
      const parsed = parsePlan(plan)
      if (actors.has(actor)) {
        if (!actorIdle(actors.get(actor).root)) {
          throw new Error('duplicate actor ' + actor)
        }
        dropActor(actor, false, [])
      }
      const root = createRuntime(parsed)
      actors.set(actor, {root, plan: parsed})
    },

    tick(steps = 1) {
      if (!Number.isInteger(steps) || steps < 1) throw new RangeError('Expected positive integer ticks')
      const events = []
      for (let i = 0; i < steps; i++) stepOnce(events)
      return events
    },

    cancel(actor) {
      actor = requireActor(actor)
      const events = []
      dropActor(actor, true, events)
      return events
    },

    snapshot() {
      const lockSnap = {}
      for (const [lock, owner] of holders.entries()) lockSnap[lock] = owner
      const actorSnap = {}
      const plans = {}
      for (const [actor, entry] of actors.entries()) {
        actorSnap[actor] = serializeRuntime(entry.root)
        plans[actor] = planToJson(entry.plan)
      }
      return cloneJson({version: 1, tick, locks: lockSnap, actors: actorSnap, plans}, 'snapshot')
    },

    restore(data) {
      const snap = validateSnapshot(data)
      tick = snap.tick
      holders.clear()
      waiting.clear()
      actors.clear()
      for (const lock of Object.keys(snap.locks).sort()) holders.set(lock, snap.locks[lock])
    for (const actor of Object.keys(snap.actors).sort()) {
      requireActor(actor)
      if (!Object.prototype.hasOwnProperty.call(snap.plans, actor)) {
        throw new TypeError('Missing snapshot plan for actor ' + actor)
      }
      const plan = parsePlan(snap.plans[actor], 'snapshot.plans.' + actor)
        const root = deserializeRuntime(snap.actors[actor])
        bindPlans(root, plan)
        actors.set(actor, {root, plan})
      }
    },

    preview(actor, plan, steps) {
      actor = requireActor(actor)
      parsePlan(plan)
      if (!Number.isInteger(steps) || steps < 0) throw new RangeError('Expected non-negative integer ticks')
      const sim = createActions()
      sim.restore(cloneJson(this.snapshot(), 'snapshot'))
      sim.cancel(actor)
      sim.start(actor, plan)
      if (steps === 0) return []
      return sim.tick(steps)
    },

    explain(actor) {
      actor = requireActor(actor)
      const entry = actors.get(actor)
      if (!entry) return {actor, status: 'idle', leaves: []}
      const leaves = []
      collectLeaves(entry.root, leaves)
      const detail = leaves
        .filter((l) => l.state !== 'done' && l.state !== 'cancelled')
        .map((l) => ({
          action: l.action,
          state: l.state === 'run' ? 'running' : 'waiting',
          ticksLeft: l.state === 'run' ? l.left : null,
          locks: l.locks.slice(),
        }))
      let status = 'idle'
      if (detail.some((d) => d.state === 'running')) status = 'running'
      else if (detail.length) status = 'waiting'
      return {actor, status, leaves: detail}
    },
  }
}

export default createActions