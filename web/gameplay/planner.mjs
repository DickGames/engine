// Pure GOAP + HTN helpers for Mauri 2D/3D. No imports. Usage:
//   const r = planGoal({hasKey:true}, {doorOpen:true}, actions, {maxNodes:500})
//   const e = expandTasks(['meal'], methods, {hasFood:true})

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function keyName(key, label) {
  if (typeof key !== 'string' || key === '') throw new TypeError(label + ' keys must be non-empty strings')
  if (UNSAFE.has(key)) throw new TypeError(label + ' has unsafe key "' + key + '"')
  return key
}

/** Keep only true facts (absent/false are equivalent). */
function copyState(src, label) {
  if (!isPlain(src)) throw new TypeError(label + ' must be a plain object')
  const out = {}
  for (const key of Object.keys(src).sort()) {
    keyName(key, label)
    if (typeof src[key] !== 'boolean') throw new TypeError(label + '.' + key + ' must be boolean')
    if (src[key] === true) out[key] = true
  }
  return out
}

/** Keep true and false (for goal / requires / effects). */
function copyBoolMap(src, label, required) {
  if (src == null) {
    if (required) throw new TypeError(label + ' is required')
    return null
  }
  if (!isPlain(src)) throw new TypeError(label + ' must be a plain object')
  const out = {}
  for (const key of Object.keys(src).sort()) {
    keyName(key, label)
    if (typeof src[key] !== 'boolean') throw new TypeError(label + '.' + key + ' must be boolean')
    out[key] = src[key] === true
  }
  return out
}

function factAt(facts, key) {
  return facts[key] === true
}

function matches(req, facts) {
  if (req == null) return true
  for (const key of Object.keys(req)) {
    if (factAt(facts, key) !== (req[key] === true)) return false
  }
  return true
}

function applyEffects(facts, effects) {
  const next = {}
  for (const key of Object.keys(facts)) {
    if (facts[key] === true) next[key] = true
  }
  for (const key of Object.keys(effects)) {
    if (effects[key] === true) next[key] = true
    else delete next[key]
  }
  return next
}

function stateKey(facts) {
  return Object.keys(facts)
    .filter((k) => facts[k] === true)
    .sort()
    .join('\0')
}

function finiteNonNeg(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    throw new TypeError(label + ' must be a finite number >= 0')
  }
  return n === 0 ? 0 : n
}

function requireActions(actions) {
  if (!Array.isArray(actions)) throw new TypeError('actions must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < actions.length; i++) {
    const raw = actions[i]
    if (!isPlain(raw)) throw new TypeError('actions[' + i + '] must be a plain object')
    if (typeof raw.id !== 'string' || raw.id === '') {
      throw new TypeError('actions[' + i + '].id must be a non-empty string')
    }
    if (seen.has(raw.id)) throw new TypeError('duplicate action id "' + raw.id + '"')
    seen.add(raw.id)
    const requires = copyBoolMap(raw.requires, 'actions[' + i + '].requires', false)
    const effects = copyBoolMap(raw.effects, 'actions[' + i + '].effects', true)
    if (Object.keys(effects).length === 0) {
      throw new TypeError('actions[' + i + '].effects must not be empty')
    }
    const cost = raw.cost === undefined ? 1 : finiteNonNeg(raw.cost, 'actions[' + i + '].cost')
    const risk = raw.risk === undefined ? 0 : finiteNonNeg(raw.risk, 'actions[' + i + '].risk')
    const weight = cost + risk
    out.push({ id: raw.id, requires, effects, weight: weight === 0 ? 0 : weight })
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return out
}

function goalMet(facts, goal) {
  for (const key of Object.keys(goal)) {
    if (factAt(facts, key) !== (goal[key] === true)) return false
  }
  return true
}

function cmpSteps(a, b) {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    if (a[i] < b[i]) return -1
    if (a[i] > b[i]) return 1
  }
  return a.length - b.length
}

function betterPath(costA, stepsA, costB, stepsB) {
  if (costA < costB) return true
  if (costA > costB) return false
  return cmpSteps(stepsA, stepsB) < 0
}

function pushFrontier(frontier, node) {
  let i = frontier.length
  frontier.push(node)
  while (i > 0) {
    const p = (i - 1) >> 1
    const a = frontier[i]
    const b = frontier[p]
    if (!betterPath(a.cost, a.steps, b.cost, b.steps)) break
    frontier[i] = b
    frontier[p] = a
    i = p
  }
}

function popFrontier(frontier) {
  const top = frontier[0]
  const last = frontier.pop()
  if (frontier.length === 0) return top
  frontier[0] = last
  let i = 0
  for (;;) {
    const l = i * 2 + 1
    const r = l + 1
    let best = i
    if (
      l < frontier.length &&
      betterPath(frontier[l].cost, frontier[l].steps, frontier[best].cost, frontier[best].steps)
    ) {
      best = l
    }
    if (
      r < frontier.length &&
      betterPath(frontier[r].cost, frontier[r].steps, frontier[best].cost, frontier[best].steps)
    ) {
      best = r
    }
    if (best === i) break
    const tmp = frontier[i]
    frontier[i] = frontier[best]
    frontier[best] = tmp
    i = best
  }
  return top
}

export function planGoal(initial, goal, actions, options = {}) {
  const start = copyState(initial, 'initial')
  const want = copyBoolMap(goal, 'goal', true)
  const list = requireActions(actions)
  if (options == null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object')
  }
  let maxNodes = options.maxNodes === undefined ? 1000 : options.maxNodes
  if (
    typeof maxNodes !== 'number' ||
    !Number.isFinite(maxNodes) ||
    maxNodes < 0 ||
    maxNodes !== Math.floor(maxNodes)
  ) {
    throw new TypeError('maxNodes must be a finite integer >= 0')
  }
  maxNodes = maxNodes === 0 ? 0 : maxNodes

  if (goalMet(start, want)) {
    return { status: 'found', steps: [], cost: 0, visited: 0 }
  }
  if (maxNodes === 0) {
    return { status: 'budget', steps: [], cost: null, visited: 0 }
  }

  const frontier = []
  const best = new Map()
  const startKey = stateKey(start)
  const startNode = { key: startKey, facts: start, cost: 0, steps: [] }
  best.set(startKey, startNode)
  pushFrontier(frontier, startNode)

  let visited = 0
  while (frontier.length > 0) {
    const node = popFrontier(frontier)
    const known = best.get(node.key)
    if (known && betterPath(known.cost, known.steps, node.cost, node.steps)) continue

    visited += 1
    if (goalMet(node.facts, want)) {
      return {
        status: 'found',
        steps: node.steps.slice(),
        cost: node.cost === 0 ? 0 : node.cost,
        visited,
      }
    }
    if (visited >= maxNodes) {
      return { status: 'budget', steps: [], cost: null, visited }
    }

    for (const action of list) {
      if (!matches(action.requires, node.facts)) continue
      const nextFacts = applyEffects(node.facts, action.effects)
      const nextKey = stateKey(nextFacts)
      const nextCost = node.cost + action.weight
      const nextSteps = node.steps.concat(action.id)
      const prev = best.get(nextKey)
      if (prev && !betterPath(nextCost, nextSteps, prev.cost, prev.steps)) continue
      const nextNode = {
        key: nextKey,
        facts: nextFacts,
        cost: nextCost === 0 ? 0 : nextCost,
        steps: nextSteps,
      }
      best.set(nextKey, nextNode)
      pushFrontier(frontier, nextNode)
    }
  }

  return { status: 'unreachable', steps: [], cost: null, visited }
}

function requireMethods(methods) {
  if (!Array.isArray(methods)) throw new TypeError('methods must be an array')
  const out = []
  for (let i = 0; i < methods.length; i++) {
    const raw = methods[i]
    if (!isPlain(raw)) throw new TypeError('methods[' + i + '] must be a plain object')
    if (typeof raw.task !== 'string' || raw.task === '') {
      throw new TypeError('methods[' + i + '].task must be a non-empty string')
    }
    if (!Array.isArray(raw.steps)) throw new TypeError('methods[' + i + '].steps must be an array')
    const steps = []
    for (let j = 0; j < raw.steps.length; j++) {
      if (typeof raw.steps[j] !== 'string' || raw.steps[j] === '') {
        throw new TypeError('methods[' + i + '].steps[' + j + '] must be a non-empty string')
      }
      steps.push(raw.steps[j])
    }
    out.push({
      task: raw.task,
      requires: copyBoolMap(raw.requires, 'methods[' + i + '].requires', false),
      steps,
      order: i,
    })
  }
  return out
}

function requireTaskList(tasks, label) {
  if (!Array.isArray(tasks)) throw new TypeError(label + ' must be an array')
  const out = []
  for (let i = 0; i < tasks.length; i++) {
    if (typeof tasks[i] !== 'string' || tasks[i] === '') {
      throw new TypeError(label + '[' + i + '] must be a non-empty string')
    }
    out.push(tasks[i])
  }
  return out
}

function pickMethod(candidates, facts) {
  const applicable = []
  for (const m of candidates) {
    if (matches(m.requires, facts)) applicable.push(m)
  }
  if (applicable.length === 0) return null
  applicable.sort((a, b) => {
    const c = cmpSteps(a.steps, b.steps)
    if (c !== 0) return c
    return a.order - b.order
  })
  return applicable[0]
}

export function expandTasks(tasks, methods, facts) {
  const queue = requireTaskList(tasks, 'tasks')
  const list = requireMethods(methods)
  const world = copyState(facts, 'facts')

  const byTask = new Map()
  for (const m of list) {
    let bucket = byTask.get(m.task)
    if (!bucket) {
      bucket = []
      byTask.set(m.task, bucket)
    }
    bucket.push(m)
  }

  const steps = []
  const stack = []

  function expand(task) {
    if (stack.includes(task)) {
      return { status: 'cycle', steps: [], trace: stack.concat(task) }
    }
    const candidates = byTask.get(task)
    if (!candidates) {
      steps.push(task)
      return null
    }
    const method = pickMethod(candidates, world)
    if (!method) {
      return { status: 'blocked', steps: [], trace: stack.concat(task) }
    }
    stack.push(task)
    for (const sub of method.steps) {
      const err = expand(sub)
      if (err) return err
    }
    stack.pop()
    return null
  }

  for (const task of queue) {
    const err = expand(task)
    if (err) return err
  }
  return { status: 'ok', steps, trace: [] }
}

export default { planGoal, expandTasks }
