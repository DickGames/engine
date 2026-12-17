/** Browser turn/step starters: rpg, tycoon, city, roguelike. Russian UI text. */

function clone(v) {
  return JSON.parse(JSON.stringify(v))
}

function blank(w, h) {
  return Array.from({ length: h }, () => Array.from({ length: w }, () => ''))
}

function api(initial, render, apply) {
  let s = clone(initial)
  const frozen = () => s.won || s.lost
  return {
    view() {
      const v = render(s)
      return {
        title: v.title,
        goal: v.goal,
        status: v.status,
        metric: v.metric,
        board: v.board,
        actions: frozen() ? [] : v.actions.slice(0, 6),
        won: !!s.won,
        lost: !!s.lost,
      }
    },
    act(id) {
      if (frozen() || typeof id !== 'string') return
      const allowed = new Set(render(s).actions.map((a) => a.id))
      if (!allowed.has(id)) return
      apply(s, id)
    },
    snapshot() {
      return clone(s)
    },
    restore(snapshot) {
      s = clone(snapshot)
    },
  }
}

/** Equip, close in, heal, then finish the foe. */
export function rpg() {
  const W = 5
  const H = 3
  const FOE_X = 4
  return api(
    {
      x: 0,
      y: 1,
      hp: 8,
      foe: 12,
      equipped: false,
      potion: 1,
      won: false,
      lost: false,
      note: 'Экипируйтесь и сразите врага.',
    },
    (s) => {
      const board = blank(W, H)
      board[s.y][s.x] = s.equipped ? '⚔️' : '🧑'
      if (s.foe > 0) board[1][FOE_X] = '💀'
      if (s.potion > 0) board[0][0] = '🧪'
      const actions = []
      if (!s.won && !s.lost) {
        if (s.x > 0) actions.push({ id: 'left', label: 'Влево' })
        if (s.x < FOE_X - 1) actions.push({ id: 'right', label: 'Вправо' })
        if (!s.equipped) actions.push({ id: 'equip', label: 'Меч' })
        if (s.potion > 0) actions.push({ id: 'drink', label: 'Зелье' })
        if (s.equipped && s.x === FOE_X - 1 && s.foe > 0) {
          actions.push({ id: 'strike', label: 'Удар' })
        }
      }
      return {
        title: 'RPG',
        goal: 'Наденьте меч, выпейте зелье и победите врага',
        status: s.note,
        metric: `ОЗ ${s.hp} · враг ${s.foe} · зелье ${s.potion}`,
        board,
        actions,
      }
    },
    (s, id) => {
      if (id === 'left') {
        s.x -= 1
        s.note = 'Шаг влево.'
      } else if (id === 'right') {
        s.x += 1
        s.note = 'Шаг к врагу.'
      } else if (id === 'equip') {
        s.equipped = true
        s.note = 'Меч в руке.'
      } else if (id === 'drink') {
        s.potion -= 1
        s.hp += 6
        s.note = 'Зелье: +6 ОЗ.'
      } else if (id === 'strike') {
        s.foe = Math.max(0, s.foe - 4)
        s.note = `Удар мечом: враг ${s.foe}.`
        if (s.foe === 0) {
          s.won = true
          s.note = 'Враг повержен.'
          return
        }
        s.hp = Math.max(0, s.hp - 5)
        if (s.hp === 0) {
          s.lost = true
          s.note = 'Герой пал в бою.'
        } else {
          s.note = `Ответный удар: ОЗ ${s.hp}.`
        }
      }
    },
  )
}

/** Buy inputs, craft gear, sell at a profit. */
export function tycoon() {
  const W = 7
  const H = 3
  const VENDOR = 1
  const SHOP = 3
  const BUYER = 5
  const START = 30
  return api(
    {
      x: SHOP,
      coins: START,
      ore: 0,
      wood: 0,
      gear: 0,
      won: false,
      lost: false,
      note: 'Закупите сырьё, скрафтите и продайте.',
    },
    (s) => {
      const board = blank(W, H)
      board[1][VENDOR] = '🏪'
      board[1][SHOP] = '🔧'
      board[1][BUYER] = '💰'
      board[1][s.x] = '🧑'
      const actions = []
      if (!s.won && !s.lost) {
        if (s.x > 0) actions.push({ id: 'left', label: 'Влево' })
        if (s.x < W - 1) actions.push({ id: 'right', label: 'Вправо' })
        if (s.x === VENDOR && s.coins >= 8 && s.ore < 2) {
          actions.push({ id: 'buy_ore', label: 'Руда' })
        }
        if (s.x === VENDOR && s.coins >= 5 && s.wood < 1) {
          actions.push({ id: 'buy_wood', label: 'Дерево' })
        }
        if (s.x === SHOP && s.ore >= 2 && s.wood >= 1 && s.gear < 1) {
          actions.push({ id: 'craft', label: 'Крафт' })
        }
        if (s.x === BUYER && s.gear > 0) {
          actions.push({ id: 'sell', label: 'Продать' })
        }
      }
      return {
        title: 'Магнат',
        goal: 'Получите прибыль: купите, скрафтите, продайте',
        status: s.note,
        metric: `🪙 ${s.coins} · руда ${s.ore} · дерево ${s.wood} · шестерня ${s.gear}`,
        board,
        actions,
      }
    },
    (s, id) => {
      if (id === 'left') {
        s.x -= 1
        s.note = 'К прилавку слева.'
      } else if (id === 'right') {
        s.x += 1
        s.note = 'К прилавку справа.'
      } else if (id === 'buy_ore') {
        s.coins -= 8
        s.ore += 2
        s.note = 'Куплено 2 руды за 8.'
      } else if (id === 'buy_wood') {
        s.coins -= 5
        s.wood += 1
        s.note = 'Куплено дерево за 5.'
      } else if (id === 'craft') {
        s.ore -= 2
        s.wood -= 1
        s.gear += 1
        s.note = 'Собрана шестерня.'
      } else if (id === 'sell') {
        s.gear -= 1
        s.coins += 20
        s.note = `Продажа: 🪙 ${s.coins}.`
        if (s.coins > START) {
          s.won = true
          s.note = `Прибыль ${s.coins - START} монет.`
        } else {
          s.lost = true
          s.note = 'Сделка без прибыли.'
        }
      }
    },
  )
}

/** Place a temporary scaffold, build the hall, then clear the bypass. */
export function city() {
  const W = 4
  const H = 3
  // cell index = y * W + x; scaffold@1, hall@5, bypass@4
  return api(
    {
      cx: 0,
      cy: 0,
      scaffold: false,
      hall: false,
      blocked: [],
      won: false,
      lost: false,
      note: 'Поставьте леса, зал, затем уберите леса.',
    },
    (s) => {
      const board = blank(W, H)
      for (const i of s.blocked) {
        board[(i / W) | 0][i % W] = i === 5 ? '🏛️' : '🧱'
      }
      const idx = s.cy * W + s.cx
      const here = board[s.cy][s.cx]
      board[s.cy][s.cx] = here ? '📌' : '➕'
      const actions = []
      if (!s.won && !s.lost) {
        if (s.cx > 0) actions.push({ id: 'left', label: 'Влево' })
        if (s.cx < W - 1) actions.push({ id: 'right', label: 'Вправо' })
        if (s.cy > 0) actions.push({ id: 'up', label: 'Вверх' })
        if (s.cy < H - 1) actions.push({ id: 'down', label: 'Вниз' })
        if (!s.scaffold && idx === 1) actions.push({ id: 'scaffold', label: 'Леса' })
        if (s.scaffold && !s.hall && idx === 5) actions.push({ id: 'hall', label: 'Зал' })
        if (s.scaffold && s.hall) actions.push({ id: 'demolish', label: 'Снос' })
      }
      return {
        title: 'Город',
        goal: 'Зал стоит, леса сняты, обход свободен',
        status: s.note,
        metric: `Курсор ${idx} · блоки ${s.blocked.join(',') || '—'}`,
        board,
        actions,
      }
    },
    (s, id) => {
      if (id === 'left') {
        s.cx -= 1
        s.note = 'Курсор влево.'
      } else if (id === 'right') {
        s.cx += 1
        s.note = 'Курсор вправо.'
      } else if (id === 'up') {
        s.cy -= 1
        s.note = 'Курсор вверх.'
      } else if (id === 'down') {
        s.cy += 1
        s.note = 'Курсор вниз.'
      } else if (id === 'scaffold') {
        s.scaffold = true
        s.blocked = [1]
        s.note = 'Леса на клетке 1.'
      } else if (id === 'hall') {
        s.hall = true
        s.blocked = [1, 5]
        s.note = 'Зал на клетке 5.'
      } else if (id === 'demolish') {
        s.scaffold = false
        s.blocked = [5]
        const bypass = !s.blocked.includes(4) && s.blocked.includes(5) && !s.blocked.includes(1)
        if (bypass && s.hall) {
          s.won = true
          s.note = 'Обход свободен, зал на месте.'
        } else {
          s.lost = true
          s.note = 'Планировка сломана.'
        }
      }
    },
  )
}

/** Explore a fixed dungeon, sense the cache, then loot it. */
export function roguelike() {
  const W = 6
  const H = 4
  const CACHE = { x: 4, y: 2 }
  const WALLS = new Set(['2,0', '2,1'])
  const TRAP = { x: 5, y: 0 }
  return api(
    {
      x: 0,
      y: 0,
      seen: false,
      looted: false,
      won: false,
      lost: false,
      note: 'Осмотритесь и найдите тайник.',
    },
    (s) => {
      const board = blank(W, H)
      for (const key of WALLS) {
        const [x, y] = key.split(',').map(Number)
        board[y][x] = '⬛'
      }
      if (s.seen) board[TRAP.y][TRAP.x] = '⚠️'
      if (s.seen && !s.looted) board[CACHE.y][CACHE.x] = '💎'
      if (!s.lost) board[s.y][s.x] = '🗡️'
      const actions = []
      if (!s.won && !s.lost) {
        const tryPush = (id, label, nx, ny) => {
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) return
          if (WALLS.has(`${nx},${ny}`)) return
          actions.push({ id, label })
        }
        tryPush('left', 'Влево', s.x - 1, s.y)
        tryPush('right', 'Вправо', s.x + 1, s.y)
        tryPush('up', 'Вверх', s.x, s.y - 1)
        tryPush('down', 'Вниз', s.x, s.y + 1)
        if (!s.seen) actions.push({ id: 'look', label: 'Обзор' })
        if (s.seen && s.x === CACHE.x && s.y === CACHE.y && !s.looted) {
          actions.push({ id: 'loot', label: 'Тайник' })
        }
      }
      return {
        title: 'Roguelike',
        goal: 'Обнаружьте тайник обзором и заберите добычу',
        status: s.note,
        metric: s.seen ? `Кэш ${CACHE.x},${CACHE.y} · поз ${s.x},${s.y}` : `Туман · поз ${s.x},${s.y}`,
        board,
        actions,
      }
    },
    (s, id) => {
      const step = (dx, dy) => {
        s.x += dx
        s.y += dy
        if (s.x === TRAP.x && s.y === TRAP.y) {
          s.lost = true
          s.note = 'Ловушка!'
          return
        }
        s.note = `Шаг до ${s.x},${s.y}.`
      }
      if (id === 'left') step(-1, 0)
      else if (id === 'right') step(1, 0)
      else if (id === 'up') step(0, -1)
      else if (id === 'down') step(0, 1)
      else if (id === 'look') {
        s.seen = true
        s.note = `Тайник замечен: ${CACHE.x},${CACHE.y}.`
      } else if (id === 'loot') {
        s.looted = true
        s.won = true
        s.note = 'Тайник пуст — победа.'
      }
    },
  )
}
