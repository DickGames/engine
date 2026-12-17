import { createCharacter } from '../../web/2d/character.mjs'
import { chooseUtility, createFSM, createTree } from '../../web/gameplay/decisions.mjs'
import { createReplica, projectView } from '../../web/gameplay/replica.mjs'
import { planGoal } from '../../web/gameplay/planner.mjs'

/** @returns {{won:boolean,steps:number,events:string[],state:object}} */
function out(won, steps, events, state) {
  return { won: !!won, steps, events, state }
}

/** Jump a gap onto the goal pad with the 2D character controller. */
export function platformer() {
  const events = []
  let steps = 0
  const hero = createCharacter({ x: 8, y: 10, width: 8, height: 10 })
  const surfaces = [
    { id: 'start', x: 0, y: 50, w: 36, h: 6 },
    { id: 'goal', x: 56, y: 50, w: 40, h: 6 },
  ]

  let pose = hero.move(0, 80, surfaces)
  events.push(`land ${pose.support}`)
  steps++

  let vy = 0
  let jumped = false
  for (let i = 0; i < 24 && pose.support !== 'goal'; i++) {
    if (pose.grounded && pose.x + 8 > 28 && !jumped) {
      vy = -14
      jumped = true
      events.push('jump')
    } else if (pose.grounded) {
      vy = 0
    } else {
      vy += 1.5
    }
    const dx = pose.support === 'goal' ? 0 : 3.5
    pose = hero.move(dx, vy, surfaces)
    steps++
  }
  if (pose.support === 'goal') events.push('reach goal')

  return out(pose.support === 'goal' && pose.grounded, steps, events, {
    x: pose.x,
    y: pose.y,
    support: pose.support,
    jumped,
  })
}

/** Bot picks a route, brakes into corners, clears checkpoints. */
export function racing() {
  const events = []
  let steps = 0
  const hazard = true
  const route = chooseUtility([
    { id: 'inner', score: hazard ? 2 : 9, reason: 'tight' },
    { id: 'outer', score: hazard ? 8 : 4, reason: 'safe' },
  ])
  events.push(`route ${route.choice}`)
  steps++

  const fsm = createFSM('grid', [
    { from: 'grid', event: 'go', to: 'race.run' },
    { from: 'race.run', event: 'corner', to: 'race.brake' },
    { from: 'race.brake', event: 'clear', to: 'race.run' },
    { from: 'race', event: 'lap', to: 'done' },
  ])
  fsm.send('go')
  events.push(`state ${fsm.state()}`)
  steps++

  const ctx = { speed: 12, cornerDist: 4, braking: false }
  const tree = createTree({
    type: 'selector',
    children: [
      {
        type: 'sequence',
        children: [
          { type: 'condition', check: (c) => c.cornerDist < 6 && c.speed > 6 },
          {
            type: 'action',
            tick: (c) => {
              c.speed = Math.max(3, c.speed - 4)
              c.braking = true
              return 'success'
            },
          },
        ],
      },
      {
        type: 'action',
        tick: (c) => {
          c.speed = Math.min(12, c.speed + 2)
          c.braking = false
          return 'success'
        },
      },
    ],
  })

  const checkpoints = ['A', 'B', 'C']
  const cleared = []
  for (const cp of checkpoints) {
    ctx.cornerDist = cp === 'B' ? 3 : 10
    tree.tick(ctx)
    if (ctx.braking) {
      fsm.send('corner')
      events.push(`brake ${cp}`)
      fsm.send('clear')
    } else {
      events.push(`cruise ${cp}`)
    }
    cleared.push(cp)
    steps++
    ctx.cornerDist = 10
  }
  fsm.send('lap')
  events.push(`finish ${fsm.state()}`)
  steps++

  const won =
    route.choice === 'outer' &&
    fsm.state() === 'done' &&
    cleared.length === 3 &&
    events.some((e) => e.startsWith('brake'))
  return out(won, steps, events, {
    route: route.choice,
    speed: ctx.speed,
    checkpoints: cleared,
    state: fsm.state(),
  })
}

/** Deal private hands; project views; replica holds only allowed cards. */
export function cards() {
  const events = []
  let steps = 0
  const world = {
    entities: {
      hand1: { owner: 'p1', seat: 0, private: { cards: ['A', '9'] } },
      hand2: { owner: 'p2', seat: 1, private: { cards: ['K', '7'] } },
      trick: { owner: 'table', plays: [] },
    },
  }

  const v1 = projectView(world, { id: 'p1', interest: ['hand1', 'hand2', 'trick'] })
  const v2 = projectView(world, { id: 'p2', interest: ['hand1', 'hand2', 'trick'] })
  events.push('project hands')
  steps++

  const r1 = createReplica({ id: 'p1', interest: ['hand1', 'trick'] })
  r1.apply({
    seq: 1,
    epoch: 1,
    full: true,
    upserts: [
      { id: 'hand1', owner: 'p1', revision: 1, data: { cards: ['A', '9'] } },
      { id: 'trick', owner: 'table', revision: 1, data: { plays: [] } },
    ],
    removed: [],
  })
  events.push('deal p1')
  steps++

  const r2 = createReplica({ id: 'p2', interest: ['hand2', 'trick'] })
  r2.apply({
    seq: 1,
    epoch: 1,
    full: true,
    upserts: [
      { id: 'hand2', owner: 'p2', revision: 1, data: { cards: ['K', '7'] } },
      { id: 'trick', owner: 'table', revision: 1, data: { plays: [] } },
    ],
    removed: [],
  })
  events.push('deal p2')
  steps++

  const play = [
    { player: 'p1', card: 'A' },
    { player: 'p2', card: 'K' },
  ]
  const rank = { A: 14, K: 13, Q: 12, J: 11, '9': 9, '7': 7 }
  const winner = rank[play[0].card] > rank[play[1].card] ? play[0].player : play[1].player
  r1.apply({
    seq: 2,
    epoch: 1,
    upserts: [
      { id: 'hand1', owner: 'p1', revision: 2, data: { cards: ['9'] } },
      { id: 'trick', owner: 'table', revision: 2, data: { plays: play, winner } },
    ],
    removed: [],
  })
  events.push(`trick ${winner}`)
  steps++

  const snap1 = r1.snapshot()
  const hand1 = snap1.entities.find((e) => e.id === 'hand1')
  const hand2View = v1.entities.find((e) => e.id === 'hand2')
  const noLeak =
    hand2View &&
    !Object.prototype.hasOwnProperty.call(hand2View, 'private') &&
    hand2View.cards === undefined &&
    v2.entities.find((e) => e.id === 'hand1')?.cards === undefined
  const won = winner === 'p1' && noLeak && hand1?.data?.cards?.[0] === '9'

  return out(won, steps, events, {
    winner,
    p1Cards: hand1?.data?.cards,
    projected: { p1: v1.entities, p2: v2.entities },
    replica: snap1.entities.map((e) => ({ id: e.id, data: e.data })),
  })
}

/** GOAP unlock and loot via planGoal. */
export function puzzle() {
  const events = []
  let steps = 0
  const initial = { hasKey: false }
  const goal = { treasure: true }
  const actions = [
    { id: 'getKey', effects: { hasKey: true }, cost: 1 },
    { id: 'open', requires: { hasKey: true }, effects: { doorOpen: true }, cost: 1 },
    { id: 'loot', requires: { doorOpen: true }, effects: { treasure: true }, cost: 1 },
    { id: 'force', effects: { doorOpen: true }, cost: 5, risk: 2 },
  ]
  const plan = planGoal(initial, goal, actions, { maxNodes: 64 })
  events.push(`plan ${plan.status}`)
  steps++

  const facts = { ...initial }
  for (const id of plan.steps) {
    const act = actions.find((a) => a.id === id)
    for (const [k, v] of Object.entries(act.effects)) {
      if (v) facts[k] = true
      else delete facts[k]
    }
    events.push(`do ${id}`)
    steps++
  }

  const won =
    plan.status === 'found' &&
    facts.treasure === true &&
    plan.steps.join(',') === 'getKey,open,loot'
  return out(won, steps, events, {
    plan: { status: plan.status, steps: plan.steps, cost: plan.cost },
    facts,
  })
}
