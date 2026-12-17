// Guard hears through a wall, loses the trail, then retires as a merchant.
import { createComponents } from '../../web/gameplay/components.mjs'
import { createSignals } from '../../web/gameplay/signals.mjs'
import { sense, createMemory } from '../../web/gameplay/perception.mjs'
import { chooseUtility, createFSM } from '../../web/gameplay/decisions.mjs'

/** @returns {{won:boolean,steps:number,events:string[],state:object}} */
function out(won, steps, events, state) {
  return { won: !!won, steps, events, state }
}

/**
 * Author vignette for components + signals + perception + decisions:
 * conflict-safe guard→merchant patch, removeOwner cleanup, sound past a wall,
 * memory TTL interrupts pursuit, utility/FSM explain the choice.
 */
export function patrol() {
  const events = []
  let steps = 0

  const ecs = createComponents({
    hp: { defaults: { v: 10 } },
    mark: {},
    guard: { requires: ['hp'], conflicts: ['merchant'], defaults: { post: 'gate' } },
    merchant: { requires: ['hp'], conflicts: ['guard'], defaults: { stall: 'north' } },
  })
  ecs.spawn('actor', { hp: {}, guard: {} })
  ecs.spawn('stall', { mark: {} })
  ecs.link('actor', 'watches', 'stall')

  const bus = createSignals()
  const alerts = []
  bus.subscribe('alert', 'actor', (p) => alerts.push(p), { priority: 1 })

  const beforeConflict = ecs.snapshot()
  let conflictAtomic = false
  try {
    ecs.patch('actor', { add: { merchant: {} } })
  } catch {
    conflictAtomic = JSON.stringify(ecs.snapshot()) === JSON.stringify(beforeConflict)
    events.push('conflict held')
    steps++
  }

  const observer = { id: 'actor', position: [0, 0], direction: [1, 0] }
  const thief = { id: 'thief', position: [16, 0], noise: 1, light: 1 }
  const wallX = 8
  const hits = sense(observer, [thief], {
    range: 24,
    hearing: 24,
    fov: Math.PI,
    blocked: (from, to) => from[0] < wallX && to[0] > wallX,
  })
  const kinds = hits.map((h) => h.kind).sort()
  events.push(`sense ${kinds.join(',') || 'none'}`)
  steps++

  const mem = createMemory({ ttl: 4 })
  const soundHits = hits.filter((h) => h.kind === 'sound')
  mem.observe(0, soundHits)
  bus.emit('alert', { id: 'thief', via: 'sound' })
  bus.flush()
  events.push(`alert ${alerts.length}`)
  steps++

  const fsm = createFSM('duty.patrol', [
    { from: 'duty.patrol', event: 'hear', to: 'duty.pursue' },
    { from: 'duty.pursue', event: 'forget', to: 'duty.patrol' },
    { from: 'duty', event: 'retire', to: 'market' },
  ])
  fsm.send('hear')
  events.push(`fsm ${fsm.state()}`)
  steps++

  let interrupted = false
  let choiceLog = null
  for (let tick = 1; tick <= 6; tick++) {
    const recall = mem.recall(tick)
    const pick = chooseUtility([
      {
        id: 'pursue',
        score: recall.length ? 9 : 0,
        allowed: recall.length > 0,
        reason: 'fresh trail',
      },
      { id: 'patrol', score: 4, reason: 'post duty' },
      { id: 'retire', score: tick >= 5 ? 10 : 1, reason: 'shift end' },
    ])
    choiceLog = pick
    events.push(`t${tick} ${pick.choice}`)
    steps++

    if (pick.choice === 'pursue') continue
    if (fsm.matches('duty.pursue') && pick.choice !== 'pursue') {
      fsm.send('forget')
      interrupted = true
      events.push('interrupt forget')
      steps++
    }
    if (pick.choice === 'retire') {
      fsm.send('retire')
      break
    }
  }

  bus.removeOwner('actor')
  const afterCleanup = bus.inspect().subscribers.length
  events.push(`signals ${afterCleanup}`)
  steps++

  ecs.patch('actor', { remove: ['guard'], add: { merchant: {} } })
  ecs.link('actor', 'tends', 'stall')
  const explained = ecs.explain('actor')
  events.push(`role ${explained.components.join('+')}`)
  steps++

  const roles = Object.keys(ecs.get('actor').components).sort()
  const won =
    conflictAtomic &&
    kinds.length === 1 &&
    kinds[0] === 'sound' &&
    interrupted &&
    afterCleanup === 0 &&
    roles.includes('merchant') &&
    !roles.includes('guard') &&
    fsm.state() === 'market' &&
    choiceLog?.choice === 'retire'

  return out(won, steps, events, {
    conflictAtomic,
    senseKinds: kinds,
    alerts: alerts.slice(),
    interrupted,
    fsm: fsm.state(),
    choice: choiceLog,
    subscribers: afterCleanup,
    roles,
    explain: explained,
    links: ecs.get('actor').links,
  })
}
