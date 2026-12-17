import { resolveAttack, lineOfSight } from '../../web/gameplay/combat.mjs'
import { assignRoles } from '../../web/gameplay/social.mjs'
import { chooseUtility } from '../../web/gameplay/decisions.mjs'
import { alphaBeta } from '../../web/gameplay/search.mjs'
import { createGrid } from '../../web/2d/path.mjs'
import { createFormation } from '../../web/2d/formation.mjs'

/** @returns {{won:boolean,steps:number,events:string[],state:object}} */
function out(won, steps, events, state) {
  return { won: !!won, steps, events, state }
}

/** Forecast open vs cover fire, pick cover via utility, then defeat the foe. */
export function tactical() {
  const events = []
  let steps = 0
  const hero = { id: 'hero', power: 6, ap: 2, hp: 10, armor: 0 }
  const foe = { id: 'foe', power: 8, ap: 1, hp: 7, armor: 0 }

  const openForecast = resolveAttack(
    { id: foe.id, power: foe.power, ap: foe.ap },
    { id: hero.id, hp: hero.hp, armor: hero.armor },
    { cover: 0 },
  )
  const coverForecast = resolveAttack(
    { id: foe.id, power: foe.power, ap: foe.ap },
    { id: hero.id, hp: hero.hp, armor: hero.armor },
    { cover: 0.5 },
  )
  events.push(`forecast open dmg ${openForecast.damage}`)
  events.push(`forecast cover dmg ${coverForecast.damage}`)
  steps++

  const pick = chooseUtility([
    { id: 'open', score: hero.hp - openForecast.damage },
    { id: 'cover', score: hero.hp - coverForecast.damage },
  ])
  events.push(`choose ${pick.choice}`)
  steps++

  const grid = createGrid(4, 1)
  const costs = new Uint8Array([1, 1, 1, 1])
  const from = 0
  const coverCell = 2
  const route = pick.choice === 'cover' ? grid.path(from, coverCell, costs) : [from]
  events.push(`move ${route.join('>')}`)
  steps++

  const cover = pick.choice === 'cover' ? 0.5 : 0
  const los = lineOfSight(0, 0, 3, 0, (x) => cover > 0 && x === 1)
  events.push(`los cells ${los.length}`)
  steps++

  const incoming = resolveAttack(
    { id: foe.id, power: foe.power, ap: foe.ap },
    { id: hero.id, hp: hero.hp, armor: hero.armor },
    { cover },
  )
  hero.hp = Math.max(0, hero.hp - incoming.damage)
  events.push(...incoming.events)
  steps++

  while (foe.hp > 0 && hero.hp > 0 && steps < 16) {
    const shot = resolveAttack(
      { id: hero.id, power: hero.power, ap: hero.ap },
      { id: foe.id, hp: foe.hp, armor: foe.armor },
      { cost: 1, cover: 0 },
    )
    foe.hp = Math.max(0, foe.hp - shot.damage)
    events.push(...shot.events)
    steps++
  }

  return out(hero.hp > 0 && foe.hp === 0 && pick.choice === 'cover', steps, events, {
    choice: pick.choice,
    cover,
    route,
    heroHp: hero.hp,
    foeHp: foe.hp,
    forecasts: { open: openForecast.damage, cover: coverForecast.damage },
  })
}

/** Assign gather roles, path workers to nodes, stockpile ore. */
export function rts() {
  const events = []
  let steps = 0
  const agents = [
    { id: 'w1', skills: { gather: 3, haul: 1 } },
    { id: 'w2', skills: { gather: 1, haul: 4 } },
    { id: 'w3', skills: { gather: 2, haul: 2 }, available: false },
  ]
  const jobs = [
    { id: 'mine', role: 'gather', priority: 2 },
    { id: 'cart', role: 'haul', priority: 1 },
  ]
  const roles = assignRoles(agents, jobs)
  events.push(`roles ${roles.map((r) => `${r.agent}:${r.job}`).join(',')}`)
  steps++

  const form = createFormation(5, 1)
  const costs = new Uint8Array([1, 1, 1, 1, 1])
  const plan = form.plan(
    [
      { from: 0, to: 3 },
      { from: 1, to: 4 },
    ],
    costs,
  )
  events.push(`formation paths ${plan.paths.filter(Boolean).length}`)
  steps++

  const grid = createGrid(5, 1)
  let stock = 0
  const goal = 6
  const gatherer = roles.find((r) => r.job === 'mine')
  const hauler = roles.find((r) => r.job === 'cart')
  const node = 3
  const depot = 0
  const toNode = grid.path(0, node, costs)
  const toDepot = grid.path(node, depot, costs)

  for (const cell of toNode) {
    if (cell === node) stock += 4
    events.push(`gather@${cell} stock ${stock}`)
    steps++
  }
  for (const cell of toDepot) {
    if (cell === depot && stock > 0) stock += 2
    events.push(`haul@${cell} stock ${stock}`)
    steps++
  }

  const won =
    stock >= goal &&
    gatherer?.agent === 'w1' &&
    hauler?.agent === 'w2' &&
    plan.unreachable.length === 0
  return out(won, steps, events, {
    roles,
    stock,
    goal,
    paths: plan.paths,
    route: { toNode, toDepot },
  })
}

/** Wave clear: utility picks the closest threat each shot. */
export function defense() {
  const events = []
  let steps = 0
  const tower = { id: 'tower', power: 5, ap: 1, hp: 12, armor: 1 }
  const waves = [
    [
      { id: 'e1', hp: 4, armor: 0, dist: 3 },
      { id: 'e2', hp: 6, armor: 1, dist: 5 },
    ],
    [{ id: 'e3', hp: 5, armor: 0, dist: 2 }],
  ]
  const defeated = []

  for (let w = 0; w < waves.length; w++) {
    const live = waves[w].map((e) => ({ ...e }))
    events.push(`wave ${w + 1}`)
    steps++
    while (live.some((e) => e.hp > 0) && tower.hp > 0 && steps < 40) {
      const options = live
        .filter((e) => e.hp > 0)
        .map((e) => ({
          id: e.id,
          score: 20 - e.dist + (6 - e.hp),
        }))
      const pick = chooseUtility(options)
      events.push(`target ${pick.choice}`)
      steps++
      const target = live.find((e) => e.id === pick.choice)
      const shot = resolveAttack(
        { id: tower.id, power: tower.power, ap: tower.ap },
        { id: target.id, hp: target.hp, armor: target.armor },
      )
      target.hp = Math.max(0, target.hp - shot.damage)
      events.push(...shot.events)
      steps++
      if (target.hp === 0) {
        defeated.push(target.id)
        events.push(`cleared ${target.id}`)
      }

      const retal = live.find((e) => e.hp > 0)
      if (retal) {
        const hit = resolveAttack(
          { id: retal.id, power: 3, ap: 1 },
          { id: tower.id, hp: tower.hp, armor: tower.armor },
        )
        tower.hp = Math.max(0, tower.hp - hit.damage)
        events.push(...hit.events)
        steps++
        for (const e of live) {
          if (e.hp > 0) e.dist = Math.max(0, e.dist - 1)
        }
      }
    }
  }

  const won = tower.hp > 0 && defeated.length === 3
  return out(won, steps, events, {
    towerHp: tower.hp,
    defeated,
    waves: waves.length,
  })
}

/** Tiny forced-capture line; alpha-beta must take the jump to win. */
export function board() {
  const events = []
  let steps = 0

  // cells: +1 opener, -1 foe, 0 empty. turn is whose piece values move.
  /** @type {{cells:number[],turn:number}} */
  let state = { cells: [1, -1, 0, 0, 0], turn: 1 }

  function captures(s) {
    const out = []
    const me = s.turn
    const foe = -me
    for (let i = 0; i < s.cells.length; i++) {
      if (s.cells[i] !== me) continue
      for (const dir of [-1, 1]) {
        const mid = i + dir
        const land = i + dir * 2
        if (land < 0 || land >= s.cells.length) continue
        if (s.cells[mid] === foe && s.cells[land] === 0) {
          out.push({ from: i, over: mid, to: land })
        }
      }
    }
    return out
  }

  function quiet(s) {
    const out = []
    const me = s.turn
    for (let i = 0; i < s.cells.length; i++) {
      if (s.cells[i] !== me) continue
      for (const dir of [-1, 1]) {
        const to = i + dir
        if (to < 0 || to >= s.cells.length) continue
        if (s.cells[to] === 0) out.push({ from: i, over: -1, to })
      }
    }
    return out
  }

  function moves(s) {
    const caps = captures(s)
    return caps.length ? caps : quiet(s)
  }

  function play(s, m) {
    const cells = s.cells.slice()
    cells[m.to] = cells[m.from]
    cells[m.from] = 0
    if (m.over >= 0) cells[m.over] = 0
    return { cells, turn: -s.turn }
  }

  function evaluate(s) {
    const p1 = s.cells.filter((c) => c === 1).length
    const p2 = s.cells.filter((c) => c === -1).length
    if (p2 === 0 && p1 > 0) return 100
    if (p1 === 0 && p2 > 0) return -100
    return p1 - p2
  }

  const forced = captures(state)
  events.push(`forced captures ${forced.length}`)
  steps++

  let captured = false
  while (steps < 12) {
    const legal = moves(state)
    if (!legal.length) break
    const search = alphaBeta(state, {
      moves,
      play,
      evaluate,
      depth: 4,
    })
    if (!search.move) break
    events.push(
      `search ${search.move.from}>${search.move.to} score ${search.score}`,
    )
    steps++
    if (search.move.over >= 0) {
      captured = true
      events.push(`capture ${search.move.over}`)
    }
    state = play(state, search.move)
    steps++
    if (!state.cells.includes(-1) || !state.cells.includes(1)) {
      events.push('side eliminated')
      break
    }
  }

  const openerAlive = state.cells.some((c) => c === 1)
  const foeAlive = state.cells.some((c) => c === -1)
  const won = openerAlive && !foeAlive && forced.length > 0 && captured
  return out(won, steps, events, {
    cells: state.cells.slice(),
    forced: forced.length,
    captured,
    openerAlive,
    foeAlive,
  })
}
