// Long-horizon NPC intentions: decaying needs, deadlines, bounded plan, handover. No imports.
// Usage:
//   const b = createIntentions({ now: 0, needs: [...], tasks: [...], agents: [...], maxPlanNodes: 200 })
//   b.tick(5); b.start({ agentId: 'a', taskId: 'eat' }); b.handover({ fromAgent: 'a', toAgent: 'b', taskId: 'eat' })
//   b.cancel({ agentId: 'a' }); const s = b.snapshot(); b.restore(s)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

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

function finiteNonNeg(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    throw new TypeError(label + ' must be a finite number >= 0')
  }
  return n === 0 ? 0 : n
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

function cloneJson(value, label, seen) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(label + ' must be finite JSON')
    return value === 0 ? 0 : value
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
    if (UNSAFE.has(k)) throw new TypeError(label + ' has unsafe key "' + k + '"')
    out[k] = cloneJson(value[k], label + '.' + k, track)
  }
  track.delete(value)
  return out
}

function sortedStrings(list, label) {
  if (!Array.isArray(list)) throw new TypeError(label + ' must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    const s = keyName(list[i], label + '[' + i + ']')
    if (seen.has(s)) throw new RangeError(label + ' has duplicate "' + s + '"')
    seen.add(s)
    out.push(s)
  }
  out.sort()
  return out
}

function cmpLex(a, b) {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    if (a[i] < b[i]) return -1
    if (a[i] > b[i]) return 1
  }
  return a.length - b.length
}

function parseNeedDefs(raw, label) {
  if (!Array.isArray(raw)) throw new TypeError(label + ' must be an array')
  const out = new Map()
  for (let i = 0; i < raw.length; i++) {
    const n = plain(raw[i], label + '[' + i + ']')
    const id = keyName(n.id, label + '[' + i + '].id')
    if (out.has(id)) throw new RangeError('duplicate need id "' + id + '"')
    const decay = n.decay === undefined ? 0 : finiteNonNeg(n.decay, label + '[' + i + '].decay')
    const level = n.level === undefined ? 0 : finiteNonNeg(n.level, label + '[' + i + '].level')
    let critical = null
    if (n.critical !== undefined) critical = finiteNonNeg(n.critical, label + '[' + i + '].critical')
    let deadlineAt = null
    if (n.deadlineAt !== undefined) deadlineAt = finiteNonNeg(n.deadlineAt, label + '[' + i + '].deadlineAt')
    out.set(id, { id, decay, initialLevel: level, critical, deadlineAt })
  }
  return out
}

function parseTaskDefs(raw, label, needIds) {
  if (!Array.isArray(raw)) throw new TypeError(label + ' must be an array')
  const out = new Map()
  for (let i = 0; i < raw.length; i++) {
    const t = plain(raw[i], label + '[' + i + ']')
    const id = keyName(t.id, label + '[' + i + '].id')
    if (out.has(id)) throw new RangeError('duplicate task id "' + id + '"')
    const duration = posInt(t.duration, label + '[' + i + '].duration')
    const priority = t.priority === undefined ? 1 : finiteNonNeg(t.priority, label + '[' + i + '].priority')
    const risk = t.risk === undefined ? 0 : finiteNonNeg(t.risk, label + '[' + i + '].risk')
    let satisfies = null
    if (t.satisfies !== undefined) {
      satisfies = keyName(t.satisfies, label + '[' + i + '].satisfies')
      if (!needIds.has(satisfies)) throw new RangeError('task "' + id + '" satisfies unknown need')
    }
    const resources = t.resources === undefined ? [] : sortedStrings(t.resources, label + '[' + i + '].resources')
    const qualifications =
      t.qualifications === undefined ? [] : sortedStrings(t.qualifications, label + '[' + i + '].qualifications')
    out.set(id, { id, duration, priority, risk, satisfies, resources, qualifications })
  }
  const list = [...out.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { map: out, list }
}

function parseAgents(raw, label) {
  if (!Array.isArray(raw)) throw new TypeError(label + ' must be an array')
  const out = new Map()
  for (let i = 0; i < raw.length; i++) {
    const a = plain(raw[i], label + '[' + i + ']')
    const id = keyName(a.id, label + '[' + i + '].id')
    if (out.has(id)) throw new RangeError('duplicate agent id "' + id + '"')
    const qualifications =
      a.qualifications === undefined ? [] : sortedStrings(a.qualifications, label + '[' + i + '].qualifications')
    out.set(id, { id, qualifications })
  }
  return out
}

function needLevelsFromDefs(needDefs) {
  const levels = new Map()
  for (const id of [...needDefs.keys()].sort()) {
    levels.set(id, needDefs.get(id).initialLevel)
  }
  return levels
}

function applyDecay(levels, needDefs, fromTick, toTick) {
  const out = new Map()
  const dt = toTick - fromTick
  if (dt < 0) throw new RangeError('tick must not move backward')
  for (const id of [...levels.keys()].sort()) {
    const def = needDefs.get(id)
    const prev = levels.get(id)
    const next = Math.max(0, prev - def.decay * dt)
    out.set(id, next === 0 ? 0 : next)
  }
  return out
}

function urgencyForNeed(def, level, at) {
  if (level <= 0) return 0
  const urgency = level * (def.critical !== null && level <= def.critical ? 2 : 1)
  if (def.deadlineAt === null) return urgency
  // Discount deadline work by the fraction of the delivery window already lost.
  return urgency * (1 + Math.max(0, def.deadlineAt - at) / Math.max(1, def.deadlineAt))
}

function agentHasQuals(agent, task) {
  for (let i = 0; i < task.qualifications.length; i++) {
    if (!agent.qualifications.includes(task.qualifications[i])) return false
  }
  return true
}

function resourcesFree(reserveMap, resources) {
  for (let i = 0; i < resources.length; i++) {
    if (reserveMap.has(resources[i])) return false
  }
  return true
}

function betterPlan(a, b) {
  if (a.score !== b.score) return a.score > b.score
  return cmpLex(a.taskIds, b.taskIds) < 0
}

function simulateTask(levels, needDefs, task, startAt) {
  const next = new Map(levels)
  const endAt = startAt + task.duration
  let benefit = 0
  if (task.satisfies !== null) {
    const def = needDefs.get(task.satisfies)
    const lvl = next.get(task.satisfies)
    if (def.deadlineAt === null || endAt <= def.deadlineAt) {
      benefit = task.priority * urgencyForNeed(def, lvl, startAt)
    }
    next.set(task.satisfies, 0)
  }
  const decayed = applyDecay(next, needDefs, startAt, endAt)
  return { levels: decayed, endAt, benefit, cost: task.duration + task.risk }
}

function planForAgent(agent, taskList, needDefs, levels0, now, horizon, maxNodes, reserveMap) {
  const blocked = new Set()
  for (const key of reserveMap.keys()) blocked.add(key)

  function resFree(res) {
    for (let i = 0; i < res.length; i++) {
      if (blocked.has(res[i])) return false
    }
    return true
  }

  const startNode = {
    at: now,
    levels: new Map(levels0),
    taskIds: [],
    steps: [],
    score: 0,
    cost: 0,
  }
  let best = null
  const stack = [startNode]
  let visited = 0
  let exhausted = false

  while (stack.length > 0) {
    if (visited >= maxNodes) {
      exhausted = true
      break
    }
    const node = stack.pop()
    visited += 1
    if (node.at - now >= horizon) {
      if (!best || betterPlan(node, best)) best = node
      continue
    }
    let extended = false
    const children = []
    for (let ti = 0; ti < taskList.length; ti++) {
      const task = taskList[ti]
      if (!agentHasQuals(agent, task)) continue
      if (!resFree(task.resources)) continue
      const sim = simulateTask(node.levels, needDefs, task, node.at)
      if (sim.endAt > now + horizon) continue
      if (sim.benefit <= 0 && task.satisfies !== null) continue
      const taskIds = node.taskIds.concat(task.id)
      const score = node.score + sim.benefit - sim.cost
      const child = {
        at: sim.endAt,
        levels: sim.levels,
        taskIds,
        steps: node.steps.concat({ taskId: task.id, startAt: node.at, endAt: sim.endAt }),
        score: score === 0 ? 0 : score,
        cost: node.cost + sim.cost,
      }
      extended = true
      if (!best || betterPlan(child, best)) best = child
      if (sim.endAt - now < horizon) children.push(child)
    }
    for (let ci = children.length - 1; ci >= 0; ci--) stack.push(children[ci])
    if (!extended && (!best || betterPlan(node, best))) best = node
  }

  if (exhausted) {
    return { status: 'budget', steps: best ? best.steps.slice() : [], score: best ? best.score : 0, visited }
  }
  if (!best || best.steps.length === 0) {
    return { status: 'empty', steps: [], score: 0, visited }
  }
  return { status: 'found', steps: best.steps.slice(), score: best.score, visited }
}

function runningRow(taskId, agentId, progress, resources) {
  return {
    taskId,
    agentId,
    progress: progress === 0 ? 0 : progress,
    resources: resources.slice().sort(),
  }
}

function reserveRow(resourceId, taskId, agentId) {
  return { resourceId, taskId, agentId }
}

function boardSnapshot(now, levels, running, reserves, progressStore) {
  const needRows = []
  for (const id of [...levels.keys()].sort()) {
    needRows.push({ id, level: levels.get(id) === 0 ? 0 : levels.get(id) })
  }
  const runRows = []
  for (const agentId of [...running.keys()].sort()) {
    const r = running.get(agentId)
    if (r) runRows.push(runningRow(r.taskId, r.agentId, r.progress, r.resources))
  }
  const resRows = []
  for (const rid of [...reserves.keys()].sort()) {
    const row = reserves.get(rid)
    resRows.push(reserveRow(rid, row.taskId, row.agentId))
  }
  const progRows = []
  for (const taskId of [...progressStore.keys()].sort()) {
    const p = progressStore.get(taskId)
    progRows.push({ taskId, progress: p === 0 ? 0 : p })
  }
  return {
    now: now === 0 ? 0 : now,
    needs: needRows,
    running: runRows,
    reserves: resRows,
    progress: progRows,
  }
}

export function createIntentions(input) {
  const opts = plain(input, 'options')
  const needDefs = parseNeedDefs(opts.needs, 'needs')
  if (needDefs.size === 0) throw new RangeError('needs must not be empty')
  const { map: taskDefs, list: taskList } = parseTaskDefs(opts.tasks, 'tasks', needDefs)
  if (taskList.length === 0) throw new RangeError('tasks must not be empty')
  const agentDefs = parseAgents(opts.agents, 'agents')
  if (agentDefs.size === 0) throw new RangeError('agents must not be empty')

  let now = opts.now === undefined ? 0 : finiteNonNeg(opts.now, 'now')
  let maxPlanNodes = opts.maxPlanNodes === undefined ? 500 : opts.maxPlanNodes
  if (typeof maxPlanNodes !== 'number' || !Number.isFinite(maxPlanNodes) || maxPlanNodes < 0) {
    throw new TypeError('maxPlanNodes must be a finite number >= 0')
  }
  maxPlanNodes = nonNegInt(Math.floor(maxPlanNodes), 'maxPlanNodes')
  let horizon = opts.horizon === undefined ? 1000 : finiteNonNeg(opts.horizon, 'horizon')
  horizon = horizon === 0 ? 0 : horizon

  let levels = needLevelsFromDefs(needDefs)
  let lastDecayTick = now
  const running = new Map()
  for (const id of [...agentDefs.keys()].sort()) running.set(id, null)
  const reserves = new Map()
  const progressStore = new Map()

  function syncDecay(at) {
    const t = finiteNonNeg(at, 'now')
    if (t < now) throw new RangeError('tick must not move backward')
    if (t > now) {
      levels = applyDecay(levels, needDefs, lastDecayTick, t)
      lastDecayTick = t
      now = t
    }
    for (const agentId of [...running.keys()].sort()) {
      const row = running.get(agentId)
      if (!row) continue
      const def = taskDefs.get(row.taskId)
      const elapsed = t - (row.startedAt === undefined ? t : row.startedAt)
      if (elapsed > 0) {
        row.progress = Math.min(def.duration, row.progress + elapsed)
        row.startedAt = t
      }
      if (row.progress >= def.duration) {
        if (def.satisfies !== null) levels.set(def.satisfies, 0)
        for (let i = 0; i < row.resources.length; i++) reserves.delete(row.resources[i])
        progressStore.delete(row.taskId)
        running.set(agentId, null)
      }
    }
    return now
  }

  function getAgent(id) {
    const agentId = keyName(id, 'agentId')
    const agent = agentDefs.get(agentId)
    if (!agent) throw new RangeError('unknown agent "' + agentId + '"')
    return agent
  }

  function tick(at) {
    if (typeof at === "number" && at < now) throw new RangeError("tick must not move backward")
    const before = cloneJson(boardSnapshot(now, levels, running, reserves, progressStore), 'snap')
    syncDecay(at)
    const completed = []
    for (const agentId of [...agentDefs.keys()].sort()) {
      if (running.get(agentId) === null && before.running.some((r) => r.agentId === agentId)) {
        completed.push(agentId)
      }
    }
    return { now, completed }
  }

  function plan(agentIdInput, planOpts) {
    getAgent(agentIdInput)
    const agent = agentDefs.get(keyName(agentIdInput, 'agentId'))
    const po = planOpts === undefined ? {} : plain(planOpts, 'planOptions')
    let localHorizon = po.horizon === undefined ? horizon : finiteNonNeg(po.horizon, 'horizon')
    let localMax = po.maxPlanNodes === undefined ? maxPlanNodes : po.maxPlanNodes
    if (typeof localMax !== 'number' || !Number.isFinite(localMax) || localMax < 0) {
      throw new TypeError('maxPlanNodes must be a finite number >= 0')
    }
    localMax = nonNegInt(Math.floor(localMax), 'maxPlanNodes')
    syncDecay(now)
    const projected = applyDecay(levels, needDefs, lastDecayTick, now)
    return planForAgent(agent, taskList, needDefs, projected, now, localHorizon, localMax, reserves)
  }

  function start(raw) {
    const req = plain(raw, 'start')
    const agentId = keyName(req.agentId, 'agentId')
    const taskId = keyName(req.taskId, 'taskId')
    const agent = getAgent(agentId)
    const task = taskDefs.get(taskId)
    if (!task) throw new RangeError('unknown task "' + taskId + '"')
    syncDecay(now)
    if (running.get(agentId)) throw new Error('agent already running a task')
    if (!agentHasQuals(agent, task)) throw new Error('agent lacks qualifications')
    if (!resourcesFree(reserves, task.resources)) throw new Error('resources unavailable')
    const storedProgress = progressStore.has(taskId) ? progressStore.get(taskId) : 0
    if (progressStore.has(taskId)) progressStore.delete(taskId)
    const resList = task.resources.slice().sort()
    for (let i = 0; i < resList.length; i++) {
      reserves.set(resList[i], { taskId, agentId })
    }
    running.set(
      agentId,
      Object.assign(runningRow(taskId, agentId, storedProgress, resList), { startedAt: now }),
    )
    return {
      taskId,
      agentId,
      progress: storedProgress,
      resources: resList.slice(),
    }
  }

  function cancel(raw) {
    const req = plain(raw, 'cancel')
    const agentId = keyName(req.agentId, 'agentId')
    getAgent(agentId)
    syncDecay(now)
    const row = running.get(agentId)
    if (!row) throw new Error('no running task for agent')
    const def = taskDefs.get(row.taskId)
    progressStore.set(row.taskId, row.progress === 0 ? 0 : row.progress)
    for (let i = 0; i < row.resources.length; i++) reserves.delete(row.resources[i])
    running.set(agentId, null)
    return { taskId: row.taskId, agentId, progress: row.progress, duration: def.duration }
  }

  function handover(raw) {
    const req = plain(raw, 'handover')
    const fromAgent = keyName(req.fromAgent, 'fromAgent')
    const toAgent = keyName(req.toAgent, 'toAgent')
    const taskId = keyName(req.taskId, 'taskId')
    if (fromAgent === toAgent) throw new RangeError('fromAgent and toAgent must differ')
    getAgent(fromAgent)
    const target = getAgent(toAgent)
    const task = taskDefs.get(taskId)
    if (!task) throw new RangeError('unknown task "' + taskId + '"')
    syncDecay(now)

    const fromRow = running.get(fromAgent)
    if (!fromRow || fromRow.taskId !== taskId) {
      return { ok: false, reason: 'not_running' }
    }
    if (running.get(toAgent)) {
      return { ok: false, reason: 'target_busy' }
    }
    if (!agentHasQuals(target, task)) {
      return { ok: false, reason: 'unqualified' }
    }
    for (let i = 0; i < fromRow.resources.length; i++) {
      const rid = fromRow.resources[i]
      const hold = reserves.get(rid)
      if (!hold || hold.agentId !== fromAgent || hold.taskId !== taskId) {
        return { ok: false, reason: 'reservation_mismatch' }
      }
    }

    const transferred = runningRow(taskId, toAgent, fromRow.progress, fromRow.resources)
    running.set(fromAgent, null)
    running.set(toAgent, Object.assign(transferred, { startedAt: now }))
    for (let i = 0; i < fromRow.resources.length; i++) {
      const rid = fromRow.resources[i]
      reserves.set(rid, { taskId, agentId: toAgent })
    }
    return {
      ok: true,
      taskId,
      fromAgent,
      toAgent,
      progress: transferred.progress,
      resources: transferred.resources.slice(),
    }
  }

  function snapshot() {
    const prog = new Map()
    for (const [taskId, p] of progressStore.entries()) {
      prog.set(taskId, p === 0 ? 0 : p)
    }
    const runSnap = new Map()
    for (const [aid, r] of running.entries()) {
      if (!r) {
        runSnap.set(aid, null)
        continue
      }
      runSnap.set(aid, runningRow(r.taskId, r.agentId, r.progress, r.resources))
    }
    return boardSnapshot(now, levels, runSnap, reserves, prog)
  }

  function restore(raw) {
    const data = cloneJson(raw, 'snapshot')
    plain(data, 'snapshot')
    const backup = snapshot()

    function revert() {
      const inner = cloneJson(backup, 'backup')
      applySnapshot(inner)
    }

    function applySnapshot(s) {
      now = finiteNonNeg(s.now, 'snapshot.now')
      lastDecayTick = now
      if (!Array.isArray(s.needs)) throw new TypeError('snapshot.needs must be an array')
      levels = new Map()
      for (let i = 0; i < s.needs.length; i++) {
        const row = plain(s.needs[i], 'snapshot.needs[' + i + ']')
        const id = keyName(row.id, 'snapshot.needs[' + i + '].id')
        if (!needDefs.has(id)) throw new RangeError('snapshot need unknown "' + id + '"')
        levels.set(id, finiteNonNeg(row.level, 'snapshot.needs[' + i + '].level'))
      }
      for (const id of needDefs.keys()) {
        if (!levels.has(id)) throw new RangeError('snapshot missing need "' + id + '"')
      }
      if (!Array.isArray(s.running)) throw new TypeError('snapshot.running must be an array')
      if (!Array.isArray(s.reserves)) throw new TypeError('snapshot.reserves must be an array')
      if (!Array.isArray(s.progress)) throw new TypeError('snapshot.progress must be an array')

      running.clear()
      for (const id of [...agentDefs.keys()].sort()) running.set(id, null)
      reserves.clear()
      progressStore.clear()

      const seenAgents = new Set()
      for (let i = 0; i < s.running.length; i++) {
        const row = plain(s.running[i], 'snapshot.running[' + i + ']')
        const agentId = keyName(row.agentId, 'snapshot.running[' + i + '].agentId')
        const tId = keyName(row.taskId, 'snapshot.running[' + i + '].taskId')
        if (!agentDefs.has(agentId)) throw new RangeError('snapshot unknown agent')
        if (!taskDefs.has(tId)) throw new RangeError('snapshot unknown task')
        if (seenAgents.has(agentId)) throw new RangeError('duplicate running agent in snapshot')
        seenAgents.add(agentId)
        const progress = finiteNonNeg(row.progress, 'snapshot.running[' + i + '].progress')
        const resources = sortedStrings(row.resources, 'snapshot.running[' + i + '].resources')
        const def = taskDefs.get(tId)
        if (progress > def.duration) throw new RangeError('snapshot progress exceeds duration')
        running.set(agentId, Object.assign(runningRow(tId, agentId, progress, resources), { startedAt: now }))
      }

      for (let i = 0; i < s.reserves.length; i++) {
        const row = plain(s.reserves[i], 'snapshot.reserves[' + i + ']')
        const resourceId = keyName(row.resourceId, 'snapshot.reserves[' + i + '].resourceId')
        const tId = keyName(row.taskId, 'snapshot.reserves[' + i + '].taskId')
        const agentId = keyName(row.agentId, 'snapshot.reserves[' + i + '].agentId')
        if (reserves.has(resourceId)) throw new RangeError('duplicate reserve in snapshot')
        reserves.set(resourceId, { taskId: tId, agentId })
      }

      for (const [agentId, row] of running.entries()) {
        if (!row) continue
        for (let i = 0; i < row.resources.length; i++) {
          const hold = reserves.get(row.resources[i])
          if (!hold || hold.taskId !== row.taskId || hold.agentId !== agentId) {
            throw new RangeError('snapshot reserve mismatch for running task')
          }
        }
      }

      for (let i = 0; i < s.progress.length; i++) {
        const row = plain(s.progress[i], 'snapshot.progress[' + i + ']')
        const tId = keyName(row.taskId, 'snapshot.progress[' + i + '].taskId')
        if (!taskDefs.has(tId)) throw new RangeError('snapshot unknown progress task')
        if (progressStore.has(tId)) throw new RangeError('duplicate progress task')
        const runningTask = [...running.values()].find((r) => r && r.taskId === tId)
        if (runningTask) throw new RangeError('progress conflicts with running task')
        progressStore.set(tId, finiteNonNeg(row.progress, 'snapshot.progress[' + i + '].progress'))
      }

    }

    try {
      applySnapshot(data)
    } catch (err) {
      revert()
      throw err
    }
    return snapshot()
  }

  return { tick, plan, start, cancel, handover, snapshot, restore }
}

export default { createIntentions }