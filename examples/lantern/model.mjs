import {zones as defaultZones} from './zones.mjs'

const COLS = 20
const ROWS = 12
const START = {zone: 'port', x: 5, y: 8}
const MAX_HP = 5
const START_HP = 4
const SAVE_V = 1
const MOVES = new Set(['up', 'down', 'left', 'right'])
const DELTA = {up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0]}

function tile(zone, x, y) {
  if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return '#'
  return zone.rows[y]?.[x] ?? '#'
}

function walkable(zone, x, y) {
  const ch = tile(zone, x, y)
  return ch !== '#' && ch !== '~'
}

export function validateZones(zones) {
  if (!zones || typeof zones !== 'object') throw new Error('zones must be an object')
  for (const key of Object.keys(zones)) {
    const z = zones[key]
    if (!z || z.id !== key) throw new Error(`zone id mismatch: ${key}`)
    if (typeof z.title !== 'string' || !z.title) throw new Error(`zone ${key} needs title`)
    if (!Array.isArray(z.rows) || z.rows.length !== ROWS) {
      throw new Error(`zone ${key} needs ${ROWS} rows`)
    }
    for (let y = 0; y < ROWS; y++) {
      if (typeof z.rows[y] !== 'string' || z.rows[y].length !== COLS) {
        throw new Error(`zone ${key} row ${y} must be ${COLS} chars`)
      }
    }
    if (!Array.isArray(z.objects)) throw new Error(`zone ${key} needs objects`)
    const seen = new Set()
    for (const o of z.objects) {
      if (!o?.id || seen.has(o.id)) throw new Error(`zone ${key} bad object id`)
      seen.add(o.id)
      if (typeof o.kind !== 'string' || !Number.isInteger(o.x) || !Number.isInteger(o.y)) {
        throw new Error(`zone ${key} object ${o.id} bad shape`)
      }
      if (o.x < 0 || o.x >= COLS || o.y < 0 || o.y >= ROWS) {
        throw new Error(`zone ${key} object ${o.id} out of bounds`)
      }
      if (o.kind === 'exit' || o.kind === 'door') {
        if (typeof o.to !== 'string' || !zones[o.to]) throw new Error(`${o.id} bad exit`)
        if (!Array.isArray(o.spawn) || o.spawn.length !== 2) throw new Error(`${o.id} needs spawn`)
      }
    }
  }
}

function presentObjects(zones, removed, zoneId) {
  const z = zones[zoneId]
  if (!z) return []
  return z.objects
    .filter(o => !removed.has(o.id))
    .map(o => ({id: o.id, kind: o.kind, x: o.x, y: o.y}))
}

function objectAt(zones, removed, zoneId, x, y) {
  const z = zones[zoneId]
  if (!z) return null
  for (const o of z.objects) {
    if (removed.has(o.id)) continue
    if (o.x === x && o.y === y) return o
  }
  return null
}

function freshCore(zones) {
  return {
    zone: START.zone,
    x: START.x,
    y: START.y,
    dir: 'down',
    turn: 0,
    hp: START_HP,
    inventory: [],
    goal: 'Поговорите со стражником пристани.',
    message: '',
    won: false,
    lost: false,
    night: false,
    started: false,
    removed: new Set(),
  }
}

function nightForTurn(turn) {
  return (Math.floor(turn / 4) & 1) === 1
}

function goalText(core) {
  if (core.won || core.lost) return core.goal
  if (!core.started) return 'Поговорите со стражником пристани.'
  if (!core.inventory.includes('sword')) return 'Найдите меч в избушке.'
  if (!core.inventory.includes('crystal')) {
    return 'Добудьте кристалл в пещере и одолейте краба.'
  }
  return 'Принесите кристалл к маяку.'
}

function snapshot(zones, core) {
  return {
    zone: core.zone,
    x: core.x,
    y: core.y,
    dir: core.dir,
    turn: core.turn,
    hp: core.hp,
    objects: presentObjects(zones, core.removed, core.zone),
    inventory: core.inventory.slice(),
    goal: goalText(core),
    message: core.message,
    won: core.won,
    lost: core.lost,
    night: core.night,
  }
}

function applyAction(zones, core, action) {
  if (!MOVES.has(action)) throw new Error(`illegal action: ${action}`)
  if (core.won) {
    core.message = 'Бухта уже спасена.'
    return
  }
  if (core.lost) {
    core.message = 'Начните заново или загрузите журнал.'
    return
  }

  core.dir = action
  const [dx, dy] = DELTA[action]
  const nx = core.x + dx
  const ny = core.y + dy
  const zoneDef = zones[core.zone]
  const target = objectAt(zones, core.removed, core.zone, nx, ny)

  if (target) {
    interact(zones, core, target)
  } else if (walkable(zoneDef, nx, ny)) {
    core.x = nx
    core.y = ny
    core.message = ''
  } else {
    core.message = 'Туда не пройти.'
  }

  if (!core.won && !core.lost) {
    core.turn++
    core.night = nightForTurn(core.turn)
    if (core.night && !core.message) core.message = 'Сумерки. Крабы бьют сильнее.'
  }
}

function interact(zones, core, obj) {
  const kind = obj.kind
  if (kind === 'keeper') {
    core.started = true
    core.message = 'Стражник: зажгите маяк — принесите кристалл из пещеры.'
    return
  }
  if (kind === 'chest') {
    if (!core.inventory.includes('sword')) core.inventory.push('sword')
    core.removed.add(obj.id)
    core.message = 'Вы нашли меч.'
    return
  }
  if (kind === 'herb') {
    if (core.hp < MAX_HP) core.hp++
    core.removed.add(obj.id)
    core.message = 'Травы прибавили сил.'
    return
  }
  if (kind === 'crystal') {
    if (!core.removed.has('cave-crab')) {
      core.message = 'Кристалл охраняет краб.'
      return
    }
    if (!core.inventory.includes('crystal')) core.inventory.push('crystal')
    core.removed.add(obj.id)
    core.message = 'Вы взяли кристалл.'
    return
  }
  if (kind === 'crab') {
    const sword = core.inventory.includes('sword')
    const hit = sword ? 2 : 1
    let crabHp = obj.id === 'cave-crab' ? 3 : 2
    if (core._crabHp?.[obj.id] != null) crabHp = core._crabHp[obj.id]
    crabHp -= hit
    if (!core._crabHp) core._crabHp = {}
    if (crabHp <= 0) {
      core.removed.add(obj.id)
      delete core._crabHp[obj.id]
      core.message = sword ? 'Меч пронзил краба.' : 'Вы прогнали краба.'
    } else {
      core._crabHp[obj.id] = crabHp
      const crabDmg = 1 + (core.night ? 1 : 0)
      core.hp -= crabDmg
      core.message =
        crabHp === 1 ? 'Краб едва держится.' : `Краб ранил вас (−${crabDmg}).`
      if (core.hp <= 0) {
        core.hp = 0
        core.lost = true
        core.message = 'Силы иссякли.'
      }
    }
    return
  }
  if (kind === 'lamp') {
    if (!core.started) {
      core.message = 'Сначала поговорите со стражником.'
      return
    }
    if (core.inventory.includes('crystal')) {
      core.won = true
      core.message = 'Кристалл вспыхнул — маяк осветил бухту!'
    } else {
      core.message = 'Маяку нужен пещерный кристалл.'
    }
    return
  }
  if (kind === 'exit' || kind === 'door') {
    if (!walkable(zones[obj.to], obj.spawn[0], obj.spawn[1])) {
      core.message = 'Переход закрыт.'
      return
    }
    core.zone = obj.to
    core.x = obj.spawn[0]
    core.y = obj.spawn[1]
    core.message = zones[obj.to].title
    return
  }
  core.message = 'Ничего не происходит.'
}

function validateSave(save) {
  if (save == null) return []
  if (typeof save !== 'object' || Array.isArray(save)) throw new Error('corrupt save')
  if (save.v !== SAVE_V) throw new Error('corrupt save')
  if (!Array.isArray(save.actions)) throw new Error('corrupt save')
  const actions = []
  for (let i = 0; i < save.actions.length; i++) {
    const a = save.actions[i]
    if (!MOVES.has(a)) throw new Error('corrupt save')
    actions.push(a)
  }
  return actions
}

function replay(zones, actions) {
  const core = freshCore(zones)
  for (const a of actions) applyAction(zones, core, a)
  return core
}

export function createAdventure(save = null, zones = defaultZones) {
  validateZones(zones)
  const actions = validateSave(save)
  let core = replay(zones, actions)
  let journal = actions.slice()

  function step(action) {
    if (!MOVES.has(action)) throw new Error(`illegal action: ${action}`)
    const frozen = core.won || core.lost
    applyAction(zones, core, action)
    if (!frozen) journal.push(action)
  }

  return {
    state() {
      return snapshot(zones, core)
    },
    step,
    save() {
      return {v: SAVE_V, actions: journal.slice()}
    },
  }
}