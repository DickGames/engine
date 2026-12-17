// Per-NPC decision mind: FSM/tree snapshots, interrupt stack, bounded history. No imports.
// Usage:
//   const m = createMind({ id: 'guard', context: { alarm: false }, fsm: { initial: 'idle', transitions: [...] } })
//   m.send('engage'); m.checkpoint('patrol'); m.interrupt({ label: 'combat', context: { alarm: true } }); m.resume()
//   const board = createMindBoard(); board.register({ id: 'a', ... }); board.explain({ limit: 10 })

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const TREE_STATES = new Set(['idle', 'running', 'success', 'failure'])
const LEAF_TYPES = new Set(['condition', 'action'])
const COMPOSITE_TYPES = new Set(['sequence', 'selector'])
const MIND_VERSION = 1

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be a plain object')
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(label + ' must be a plain object')
  }
  return value
}

function keyName(value, label) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(label + ' must be a non-empty string')
  }
  if (UNSAFE.has(value)) throw new TypeError(label + ' has unsafe key "' + value + '"')
  return value
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError(label + ' must be a positive integer')
  }
  return n
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError(label + ' must be a non-negative integer')
  }
  return n === 0 ? 0 : n
}

function assertStateName(value, label) {
  keyName(value, label)
  const parts = value.split('.')
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].length === 0) {
      throw new RangeError(label + ' must not contain empty dotted segments')
    }
  }
}

function cloneJson(value, label, seen) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(label + ' must be finite JSON')
    return value === 0 ? 0 : value
  }
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new TypeError(label + ' must be JSON-serializable (no callbacks)')
  }
  if (typeof value !== 'object') throw new TypeError(label + ' must be JSON')
  const track = seen || new Set()
  if (track.has(value)) throw new TypeError(label + ' has a cycle')
  track.add(value)
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) out[i] = cloneJson(value[i], label + '[' + i + ']', track)
    track.delete(value)
    return out
  }
  plain(value, label)
  const out = {}
  for (const k of Object.keys(value).sort()) {
    out[k] = cloneJson(value[k], label + '.' + k, track)
  }
  track.delete(value)
  return out
}

function copyContext(raw) {
  if (raw === undefined) return {}
  return cloneJson(raw, 'context')
}

function compareUtilityEntries(a, b) {
  if (a.score !== b.score) return b.score - a.score
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  return 0
}

function chooseUtility(options) {
  if (!Array.isArray(options)) throw new TypeError('options must be an array')
  const seenIds = new Set()
  const ranked = []
  const excluded = []
  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i]
    plain(opt, 'options[' + i + ']')
    keyName(opt.id, 'options[' + i + '].id')
    if (seenIds.has(opt.id)) throw new RangeError('Duplicate option id: "' + opt.id + '"')
    seenIds.add(opt.id)
    if (typeof opt.score !== 'number' || !Number.isFinite(opt.score)) {
      throw new TypeError('options[' + i + '].score must be a finite number')
    }
    if (opt.allowed !== undefined && typeof opt.allowed !== 'boolean') {
      throw new TypeError('options[' + i + '].allowed must be a boolean when provided')
    }
    if (opt.reason !== undefined && typeof opt.reason !== 'string') {
      throw new TypeError('options[' + i + '].reason must be a string when provided')
    }
    const entry = {
      id: opt.id,
      score: opt.score === 0 ? 0 : opt.score,
      allowed: opt.allowed !== false,
    }
    if (opt.reason !== undefined) entry.reason = opt.reason
    if (entry.allowed) ranked.push(entry)
    else excluded.push(entry)
  }
  ranked.sort(compareUtilityEntries)
  excluded.sort(compareUtilityEntries)
  return { choice: ranked.length > 0 ? ranked[0].id : null, ranked, excluded }
}

function buildFsm(initial, transitions) {
  assertStateName(initial, 'fsm.initial')
  if (!Array.isArray(transitions)) throw new TypeError('fsm.transitions must be an array')
  const table = new Map()
  for (let i = 0; i < transitions.length; i += 1) {
    const t = transitions[i]
    plain(t, 'fsm.transitions[' + i + ']')
    assertStateName(t.from, 'fsm.transitions[' + i + '].from')
    keyName(t.event, 'fsm.transitions[' + i + '].event')
    assertStateName(t.to, 'fsm.transitions[' + i + '].to')
    let byEvent = table.get(t.from)
    if (!byEvent) {
      byEvent = new Map()
      table.set(t.from, byEvent)
    }
    if (byEvent.has(t.event)) {
      throw new RangeError('Duplicate transition for state "' + t.from + '" and event "' + t.event + '"')
    }
    byEvent.set(t.event, t.to)
  }
  const knownStates = new Set([initial])
  for (const [from, byEvent] of table) {
    knownStates.add(from)
    for (const to of byEvent.values()) knownStates.add(to)
  }
  const frozenTransitions = transitions.map((t) => ({
    from: t.from,
    event: t.event,
    to: t.to,
  }))
  frozenTransitions.sort((a, b) => {
    if (a.from !== b.from) return a.from < b.from ? -1 : 1
    if (a.event !== b.event) return a.event < b.event ? -1 : 1
    if (a.to !== b.to) return a.to < b.to ? -1 : 1
    return 0
  })

  let current = initial

  function findTransition(stateName, event) {
    let candidate = stateName
    while (candidate.length > 0) {
      const byEvent = table.get(candidate)
      if (byEvent && byEvent.has(event)) {
        return { matched: candidate, to: byEvent.get(event) }
      }
      const dot = candidate.lastIndexOf('.')
      if (dot === -1) break
      candidate = candidate.slice(0, dot)
    }
    return null
  }

  return {
    knownStates,
    initial,
    transitions: frozenTransitions,
    state() {
      return current
    },
    send(event) {
      keyName(event, 'event')
      const prev = current
      const found = findTransition(prev, event)
      if (!found) {
        return {
          changed: false,
          handled: false,
          from: prev,
          to: prev,
          event,
          matched: null,
        }
      }
      current = found.to
      return {
        changed: current !== prev,
        handled: true,
        from: prev,
        to: current,
        event,
        matched: found.matched,
      }
    },
    reset() {
      current = initial
      return current
    },
    setState(state) {
      assertStateName(state, 'fsm.state')
      if (!knownStates.has(state)) {
        throw new RangeError('fsm.state "' + state + '" is not compatible with this FSM')
      }
      current = state
    },
    snapshotState() {
      return { state: current }
    },
  }
}

function parseTreeSnapshot(raw, path) {
  if (raw === null || raw === undefined) return null
  plain(raw, path)
  if (!TREE_STATES.has(raw.status)) {
    throw new TypeError(path + '.status is invalid')
  }
  const status = raw.status
  const root = parseTreeNode(raw.root, path + '.root')
  return { status, root }
}

function parseTreeNode(raw, path) {
  plain(raw, path)
  if (typeof raw.type !== 'string') throw new TypeError(path + '.type must be a string')
  if (typeof raw.running !== 'boolean') throw new TypeError(path + '.running must be a boolean')
  if (COMPOSITE_TYPES.has(raw.type)) {
    if (typeof raw.index !== 'number' || !Number.isInteger(raw.index) || raw.index < 0) {
      throw new TypeError(path + '.index must be a non-negative integer')
    }
    if (!Array.isArray(raw.children)) throw new TypeError(path + '.children must be an array')
    const children = []
    for (let i = 0; i < raw.children.length; i += 1) {
      children.push(parseTreeNode(raw.children[i], path + '.children[' + i + ']'))
    }
  if (raw.children.length === 0 ? raw.index !== 0 : raw.index >= raw.children.length) {
      throw new RangeError(path + '.index out of range')
    }
    return { type: raw.type, index: raw.index, running: raw.running, children }
  }
  if (LEAF_TYPES.has(raw.type)) {
    return { type: raw.type, running: raw.running }
  }
  throw new TypeError(path + '.type must be sequence, selector, condition, or action')
}

function cloneTreeSnap(snap) {
  if (snap === null) return null
  return cloneJson(snap, 'tree')
}

function compareHistory(a, b) {
  if (a.tick !== b.tick) return a.tick - b.tick
  if (a.actor !== b.actor) return a.actor < b.actor ? -1 : 1
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1
  if (a.summary !== b.summary) return a.summary < b.summary ? -1 : 1
  return 0
}

function pushHistory(history, limit, entry) {
  history.push(entry)
  while (history.length > limit) history.shift()
}

function parseFsmConfig(raw) {
  plain(raw, 'fsm')
  const initial = raw.initial
  assertStateName(initial, 'fsm.initial')
  const transitions = raw.transitions
  const engine = buildFsm(initial, transitions)
  if (raw.state !== undefined) {
    assertStateName(raw.state, 'fsm.state')
    engine.setState(raw.state)
  }
  return engine
}

export function createMind(spec) {
  const row = plain(spec, 'spec')
  const id = keyName(row.id, 'id')
  const historyLimit = row.historyLimit === undefined ? 64 : posInt(row.historyLimit, 'historyLimit')
  let context = copyContext(row.context)
  let tick = row.tick === undefined ? 0 : nonNegInt(row.tick, 'tick')
  let fsm = row.fsm === undefined ? null : parseFsmConfig(row.fsm)
  let tree = row.tree === undefined ? null : parseTreeSnapshot(row.tree, 'tree')
  const checkpoints = new Map()
  const stack = []
  const history = []

  if (row.checkpoints !== undefined) {
    plain(row.checkpoints, 'checkpoints')
    for (const name of Object.keys(row.checkpoints).sort()) {
      keyName(name, 'checkpoints key')
      loadCheckpoint(name, row.checkpoints[name], true)
    }
  }
  if (Array.isArray(row.stack)) {
    for (let i = 0; i < row.stack.length; i += 1) {
      stack.push(parseStackFrame(row.stack[i], 'stack[' + i + ']'))
    }
  }
  if (Array.isArray(row.history)) {
    for (let i = 0; i < row.history.length; i += 1) {
      history.push(parseHistoryEntry(row.history[i], 'history[' + i + ']'))
    }
    history.sort(compareHistory)
    while (history.length > historyLimit) history.shift()
  }

  function parseStackFrame(raw, path) {
    plain(raw, path)
    const label = keyName(raw.label, path + '.label')
    const ctx = copyContext(raw.context)
    let fsmState = null
    if (raw.fsm !== undefined && raw.fsm !== null) {
      plain(raw.fsm, path + '.fsm')
      assertStateName(raw.fsm.state, path + '.fsm.state')
      fsmState = { state: raw.fsm.state }
    }
    let treeFrame = null
    if (raw.tree !== undefined && raw.tree !== null) {
      treeFrame = parseTreeSnapshot(raw.tree, path + '.tree')
    }
    return { label, context: ctx, fsm: fsmState, tree: treeFrame }
  }

  function parseHistoryEntry(raw, path) {
    plain(raw, path)
    const actor = keyName(raw.actor, path + '.actor')
    const atTick = nonNegInt(raw.tick, path + '.tick')
    const kind = keyName(raw.kind, path + '.kind')
    const summary = typeof raw.summary === 'string' ? raw.summary : ''
    const detail = raw.detail === undefined ? {} : cloneJson(raw.detail, path + '.detail')
    return { tick: atTick, actor, kind, summary, detail }
  }

  function record(kind, summary, detail) {
    tick += 1
    const entry = {
      tick,
      actor: id,
      kind,
      summary,
      detail: cloneJson(detail, 'detail'),
    }
    pushHistory(history, historyLimit, entry)
    return entry
  }

  function loadCheckpoint(name, raw, initializing) {
    plain(raw, 'checkpoint')
    const cp = {
      tick: raw.tick === undefined ? tick : nonNegInt(raw.tick, 'checkpoint.tick'),
      context: copyContext(raw.context),
      fsm: null,
      tree: null,
    }
    if (raw.fsm !== undefined && raw.fsm !== null) {
      if (!fsm) throw new RangeError('checkpoint "' + name + '" has fsm but mind has no fsm')
      plain(raw.fsm, 'checkpoint.fsm')
      assertStateName(raw.fsm.state, 'checkpoint.fsm.state')
      if (!fsm.knownStates.has(raw.fsm.state)) {
        throw new RangeError('checkpoint fsm state incompatible')
      }
      cp.fsm = { state: raw.fsm.state }
    }
    if (raw.tree !== undefined && raw.tree !== null) {
      cp.tree = parseTreeSnapshot(raw.tree, 'checkpoint.tree')
    }
    checkpoints.set(name, cp)
    if (!initializing) {
      record('checkpoint', name, { saved: true })
    }
    return cp
  }

  function applyCheckpoint(cp) {
    context = cloneJson(cp.context, 'context')
    if (cp.fsm) {
      if (!fsm) throw new RangeError('checkpoint requires fsm')
      fsm.setState(cp.fsm.state)
    }
    tree = cloneTreeSnap(cp.tree)
  }

  function captureInternal() {
    const cpMap = {}
    for (const name of [...checkpoints.keys()].sort()) {
      const cp = checkpoints.get(name)
      cpMap[name] = exportCheckpoint(cp)
    }
    const stackOut = []
    for (let i = 0; i < stack.length; i += 1) {
      const f = stack[i]
      stackOut.push({
        label: f.label,
        context: cloneJson(f.context, 'stack.context'),
        fsm: f.fsm,
        tree: cloneTreeSnap(f.tree),
      })
    }
    const hist = history.map((h) => ({
      tick: h.tick,
      actor: h.actor,
      kind: h.kind,
      summary: h.summary,
      detail: cloneJson(h.detail, 'detail'),
    }))
    return {
      version: MIND_VERSION,
      id,
      tick,
      historyLimit,
      context: cloneJson(context, 'context'),
      fsm: fsm
        ? {
            initial: fsm.initial,
            transitions: fsm.transitions.map((t) => ({ from: t.from, event: t.event, to: t.to })),
            state: fsm.state(),
          }
        : null,
      tree: cloneTreeSnap(tree),
      checkpoints: cpMap,
      stack: stackOut,
      history: hist,
    }
  }

  function exportCheckpoint(cp) {
    const out = {
      tick: cp.tick,
      context: cloneJson(cp.context, 'context'),
    }
    if (cp.fsm) out.fsm = { state: cp.fsm.state }
    if (cp.tree) out.tree = cloneTreeSnap(cp.tree)
    return out
  }

  function applyInternal(snap) {
    plain(snap, 'snapshot')
    if (snap.version !== MIND_VERSION) throw new RangeError('snapshot version mismatch')
    if (snap.id !== id) throw new RangeError('snapshot id mismatch')
    tick = nonNegInt(snap.tick, 'snapshot.tick')
    if (posInt(snap.historyLimit, 'snapshot.historyLimit') !== historyLimit) {
      throw new RangeError('snapshot historyLimit mismatch')
    }
    context = copyContext(snap.context)
    if (snap.fsm === null || snap.fsm === undefined) {
      fsm = null
    } else {
      fsm = parseFsmConfig(snap.fsm)
    }
    tree = snap.tree === null || snap.tree === undefined ? null : parseTreeSnapshot(snap.tree, 'snapshot.tree')
    checkpoints.clear()
    if (snap.checkpoints !== undefined) {
      plain(snap.checkpoints, 'snapshot.checkpoints')
      for (const name of Object.keys(snap.checkpoints).sort()) {
        loadCheckpoint(name, snap.checkpoints[name], true)
      }
    }
    stack.length = 0
    if (Array.isArray(snap.stack)) {
      for (let i = 0; i < snap.stack.length; i += 1) {
        stack.push(parseStackFrame(snap.stack[i], 'snapshot.stack[' + i + ']'))
      }
    }
    history.length = 0
    if (Array.isArray(snap.history)) {
      for (let i = 0; i < snap.history.length; i += 1) {
        history.push(parseHistoryEntry(snap.history[i], 'snapshot.history[' + i + ']'))
      }
      history.sort(compareHistory)
      while (history.length > historyLimit) history.shift()
    }
  }

  return {
    id() {
      return id
    },

    context() {
      return cloneJson(context, 'context')
    },

    patchContext(partial) {
      plain(partial, 'partial')
      const next = cloneJson(context, 'context')
      for (const k of Object.keys(partial).sort()) {
        keyName(k,'context key')
        next[k] = cloneJson(partial[k], 'partial.' + k)
      }
      context = next
      return cloneJson(context, 'context')
    },

    tick() {
      return tick
    },

    fsmState() {
      if (!fsm) return null
      return fsm.state()
    },

    send(event) {
      if (!fsm) throw new RangeError('mind has no fsm')
      const result = fsm.send(event)
      record('fsm', event, result)
      return result
    },

    setTree(snap) {
      tree = snap === null ? null : parseTreeSnapshot(snap, 'tree')
      record('tree', tree ? tree.status : 'cleared', { status: tree ? tree.status : null })
      return cloneTreeSnap(tree)
    },

    tree() {
      return cloneTreeSnap(tree)
    },

    decide(options) {
      const result = chooseUtility(options)
      record('utility', result.choice || 'none', result)
      return result
    },

    checkpoint(name) {
      const nm = keyName(name, 'name')
      const cp = {
        tick,
        context: cloneJson(context, 'context'),
        fsm: fsm ? { state: fsm.state() } : null,
        tree: cloneTreeSnap(tree),
      }
      checkpoints.set(nm, cp)
      record('checkpoint', nm, { saved: true })
      return exportCheckpoint(cp)
    },

    restoreCheckpoint(name) {
      const nm = keyName(name, 'name')
      const cp = checkpoints.get(nm)
      if (!cp) throw new RangeError('unknown checkpoint "' + nm + '"')
      const backup = captureInternal()
      try {
        applyCheckpoint(cp)
        record('checkpoint', nm, { restored: true })
        return exportCheckpoint(cp)
      } catch (err) {
        applyInternal(backup)
        throw err
      }
    },

    interrupt(frame) {
      const f = plain(frame, 'frame')
      const label = keyName(f.label, 'frame.label')
      stack.push({
        label: '__resume__',
        context: cloneJson(context, 'context'),
        fsm: fsm ? { state: fsm.state() } : null,
        tree: cloneTreeSnap(tree),
      })
      if (f.context !== undefined) context = copyContext(f.context)
      if (f.fsm !== undefined && f.fsm !== null) {
        if (!fsm) throw new RangeError('interrupt fsm requires mind fsm')
        plain(f.fsm, 'frame.fsm')
        fsm.setState(f.fsm.state)
      }
      if (f.tree !== undefined) {
        tree = f.tree === null ? null : parseTreeSnapshot(f.tree, 'frame.tree')
      }
      record('interrupt', label, { depth: stack.length })
      return stack.length
    },

    resume() {
      if (stack.length === 0) throw new RangeError('interrupt stack is empty')
      const frame = stack.pop()
      context = cloneJson(frame.context, 'context')
      if (frame.fsm) {
        if (!fsm) throw new RangeError('resume requires mind fsm')
        fsm.setState(frame.fsm.state)
      }
      tree = cloneTreeSnap(frame.tree)
      record('resume', frame.label, { depth: stack.length })
      return stack.length
    },

    interruptDepth() {
      return stack.length
    },

    explain(query) {
      const q = query === undefined ? {} : plain(query, 'query')
      let limit = q.limit === undefined ? history.length : posInt(q.limit, 'query.limit')
      const kindFilter = q.kind === undefined ? null : keyName(q.kind, 'query.kind')
      const rows = []
      for (let i = 0; i < history.length; i += 1) {
        const h = history[i]
        if (kindFilter !== null && h.kind !== kindFilter) continue
        rows.push({
          tick: h.tick,
          actor: h.actor,
          kind: h.kind,
          summary: h.summary,
          detail: cloneJson(h.detail, 'detail'),
        })
      }
      rows.sort(compareHistory)
      if (rows.length > limit) rows.splice(0, rows.length - limit)
      return rows
    },

    snapshot() {
      return captureInternal()
    },

    restore(snap) {
      const backup = captureInternal()
      try {
        applyInternal(snap)
      } catch (err) {
        applyInternal(backup)
        throw err
      }
      return captureInternal()
    },
  }
}

export function createMindBoard(spec) {
  const opts = spec === undefined ? {} : plain(spec, 'spec')
  const defaultHistory = opts.historyLimit === undefined ? 64 : posInt(opts.historyLimit, 'historyLimit')
  const minds = new Map()

  function register(npcSpec) {
    const row = plain(npcSpec, 'npc')
    const id = keyName(row.id, 'id')
    if (minds.has(id)) throw new RangeError('duplicate mind id "' + id + '"')
    const limit = row.historyLimit === undefined ? defaultHistory : posInt(row.historyLimit, 'historyLimit')
    const mind = createMind({
      id: row.id,
      context: row.context,
      fsm: row.fsm,
      tree: row.tree,
      tick: row.tick,
      checkpoints: row.checkpoints,
      stack: row.stack,
      history: row.history,
      historyLimit: limit,
    })
    if (mind.id() !== id) throw new Error('mind id mismatch')
    minds.set(id, mind)
    return mind
  }

  function get(actorId) {
    const id = keyName(actorId, 'actorId')
    const mind = minds.get(id)
    if (!mind) throw new RangeError('unknown mind "' + id + '"')
    return mind
  }

  function explain(query) {
    const q = query === undefined ? {} : plain(query, 'query')
    let limit = q.limit === undefined ? 256 : posInt(q.limit, 'query.limit')
    const actorSet =
      q.actors === undefined
        ? null
        : (() => {
            if (!Array.isArray(q.actors)) throw new TypeError('query.actors must be an array')
            const s = new Set()
            for (let i = 0; i < q.actors.length; i += 1) {
              s.add(keyName(q.actors[i], 'query.actors[' + i + ']'))
            }
            return s
          })()
    const kindFilter = q.kind === undefined ? null : keyName(q.kind, 'query.kind')
    const rows = []
    for (const id of [...minds.keys()].sort()) {
      if (actorSet !== null && !actorSet.has(id)) continue
      const part = minds.get(id).explain({ limit: 100000, kind: kindFilter || undefined })
      for (let i = 0; i < part.length; i += 1) rows.push(part[i])
    }
    rows.sort(compareHistory)
    if (rows.length > limit) rows.splice(0, rows.length - limit)
    return rows
  }

  function snapshot() {
    const actors = {}
    for (const id of [...minds.keys()].sort()) {
      actors[id] = minds.get(id).snapshot()
    }
    return { version: MIND_VERSION, historyLimit: defaultHistory, actors }
  }

  function restore(boardSnap) {
    const backup = snapshot()
    plain(boardSnap, 'snapshot')
    if (boardSnap.version !== MIND_VERSION) throw new RangeError('board snapshot version mismatch')
    try {
      plain(boardSnap.actors, 'snapshot.actors')
      const nextIds = Object.keys(boardSnap.actors).sort()
      for (let i = 0; i < nextIds.length; i += 1) {
        const aid = keyName(nextIds[i], 'snapshot.actors key')
        if (!minds.has(aid)) throw new RangeError('unknown actor in snapshot "' + aid + '"')
        minds.get(aid).restore(boardSnap.actors[aid])
      }
      for (const id of [...minds.keys()].sort()) {
        if (!Object.prototype.hasOwnProperty.call(boardSnap.actors, id)) {
          throw new RangeError('snapshot missing actor "' + id + '"')
        }
      }
    } catch (err) {
      for (const id of Object.keys(backup.actors).sort()) {
        if (minds.has(id)) minds.get(id).restore(backup.actors[id])
      }
      throw err
    }
    return snapshot()
  }

  return { register, get, explain, snapshot, restore, ids: () => [...minds.keys()].sort() }
}

export default createMind