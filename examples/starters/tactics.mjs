/** Browser turn/step starters: tactical, rts, defense, board. Russian UI text. */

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

/** Cover-or-open firefight: move to cover, hide, then finish the foe. */
export function tactical() {
  const W = 5
  const H = 3
  const COVER_X = 2
  const FOE_X = 4
  return api(
    {
      x: 0,
      y: 1,
      hp: 10,
      foe: 10,
      cover: false,
      won: false,
      lost: false,
      note: 'Выберите укрытие или открытый бой.',
    },
    (s) => {
      const board = blank(W, H)
      board[1][COVER_X] = '🪨'
      board[s.y][s.x] = s.cover ? '🛡️' : '🧑'
      board[1][FOE_X] = s.foe > 0 ? '💀' : ''
      const actions = []
      if (!s.won && !s.lost) {
        if (s.x > 0) actions.push({ id: 'left', label: 'Влево' })
        if (s.x < FOE_X - 1) actions.push({ id: 'right', label: 'Вправо' })
        if (s.x === COVER_X && !s.cover) actions.push({ id: 'hide', label: 'В укрытие' })
        if (s.cover) actions.push({ id: 'leave', label: 'Выйти' })
        if (s.foe > 0) actions.push({ id: 'fire', label: 'Огонь' })
        actions.push({ id: 'wait', label: 'Ждать' })
      }
      return {
        title: 'Тактика',
        goal: 'Займите укрытие и сразите врага',
        status: s.note,
        metric: `ОЗ ${s.hp} · враг ${s.foe}${s.cover ? ' · укрытие' : ''}`,
        board,
        actions,
      }
    },
    (s, id) => {
      const retaliate = () => {
        const dmg = s.cover ? 2 : 5
        s.hp = Math.max(0, s.hp - dmg)
        s.note = s.cover ? `Ответный огонь: −${dmg} (укрытие)` : `Ответный огонь: −${dmg}`
        if (s.hp === 0) {
          s.lost = true
          s.note = 'Герой пал без защиты.'
        }
      }
      if (id === 'left') {
        s.x -= 1
        s.cover = false
        s.note = 'Шаг влево.'
      } else if (id === 'right') {
        s.x += 1
        s.cover = false
        s.note = 'Шаг вправо.'
      } else if (id === 'hide') {
        s.cover = true
        s.note = 'В укрытии: меньше урона.'
      } else if (id === 'leave') {
        s.cover = false
        s.note = 'Покинули укрытие.'
      } else if (id === 'wait') {
        s.note = 'Ожидание…'
        if (s.foe > 0) retaliate()
      } else if (id === 'fire') {
        const dmg = 4
        s.foe = Math.max(0, s.foe - dmg)
        s.note = `Выстрел: −${dmg} врагу.`
        if (s.foe === 0) {
          s.won = true
          s.note = s.cover ? 'Враг повержен из укрытия.' : 'Враг повержен в открытую.'
          return
        }
        retaliate()
      }
    },
  )
}

/** Gather and haul ore to the depot until the stockpile goal is met. */
export function rts() {
  const W = 7
  const H = 3
  const MINE = 5
  const GOAL = 6
  return api(
    {
      x: 1,
      y: 1,
      carry: 0,
      stock: 0,
      gatherer: false,
      hauler: false,
      won: false,
      lost: false,
      note: 'Назначьте роли и доставьте руду.',
    },
    (s) => {
      const board = blank(W, H)
      board[1][0] = '🏭'
      board[1][MINE] = '⛏'
      board[s.y][s.x] = '👷'
      const actions = []
      if (!s.won && !s.lost) {
        if (!s.gatherer) actions.push({ id: 'role_gather', label: 'Сборщик' })
        if (!s.hauler) actions.push({ id: 'role_haul', label: 'Носильщик' })
        if (s.x > 0) actions.push({ id: 'left', label: 'Влево' })
        if (s.x < W - 1) actions.push({ id: 'right', label: 'Вправо' })
        if (s.x === MINE && s.gatherer && s.carry === 0) {
          actions.push({ id: 'mine', label: 'Добыть' })
        }
        if (s.x === 0 && s.hauler && s.carry > 0) {
          actions.push({ id: 'deliver', label: 'Сдать' })
        }
      }
      return {
        title: 'Стратегия',
        goal: `Накопите ${GOAL} руды на складе`,
        status: s.note,
        metric: `Склад ${s.stock}/${GOAL} · ноша ${s.carry}`,
        board,
        actions,
      }
    },
    (s, id) => {
      if (id === 'role_gather') {
        s.gatherer = true
        s.note = 'Сборщик назначен.'
      } else if (id === 'role_haul') {
        s.hauler = true
        s.note = 'Носильщик назначен.'
      } else if (id === 'left') {
        s.x -= 1
        s.note = 'Рабочий идёт к складу.'
      } else if (id === 'right') {
        s.x += 1
        s.note = 'Рабочий идёт к шахте.'
      } else if (id === 'mine') {
        s.carry = 4
        s.note = 'Добыто 4 руды.'
      } else if (id === 'deliver') {
        s.stock += s.carry + (s.hauler && s.gatherer ? 2 : 0)
        s.carry = 0
        s.note = `Склад: ${s.stock}/${GOAL}.`
        if (s.stock >= GOAL) {
          s.won = true
          s.note = 'Норма руды выполнена.'
        }
      }
    },
  )
}

/** Tower defense: pick targets before waves breach the wall. */
export function defense() {
  const W = 7
  const H = 3
  return api(
    {
      hp: 12,
      wave: 1,
      foes: [
        { id: 'e1', hp: 4, dist: 3 },
        { id: 'e2', hp: 6, dist: 5 },
      ],
      reserve: [{ id: 'e3', hp: 5, dist: 2 }],
      cleared: [],
      won: false,
      lost: false,
      note: 'Выберите ближайшую угрозу.',
    },
    (s) => {
      const board = blank(W, H)
      board[1][0] = '🗼'
      for (const f of s.foes) {
        if (f.hp <= 0) continue
        const x = Math.min(W - 1, f.dist)
        board[1][x] = f.id === 'e1' ? '👾' : f.id === 'e2' ? '👿' : '👹'
      }
      const actions = []
      if (!s.won && !s.lost) {
        for (const f of s.foes) {
          if (f.hp > 0) {
            actions.push({
              id: `shot_${f.id}`,
              label: `Удар ${f.id.toUpperCase()}`,
            })
          }
        }
        actions.push({ id: 'hold', label: 'Удержать' })
      }
      const live = s.foes.filter((f) => f.hp > 0).length
      return {
        title: 'Оборона',
        goal: 'Отбейте обе волны, башня должна устоять',
        status: s.note,
        metric: `Волна ${s.wave} · ОЗ ${s.hp} · врагов ${live}`,
        board,
        actions,
      }
    },
    (s, id) => {
      const advance = () => {
        for (const f of s.foes) {
          if (f.hp <= 0) continue
          f.dist = Math.max(0, f.dist - 1)
          if (f.dist === 0) {
            s.hp = Math.max(0, s.hp - 3)
            s.note = `${f.id} у стены: башня −3.`
          }
        }
        if (s.hp === 0) {
          s.lost = true
          s.note = 'Башня разрушена.'
          return
        }
        if (s.foes.every((f) => f.hp <= 0)) {
          if (s.reserve.length) {
            s.foes = s.reserve.splice(0, s.reserve.length)
            s.wave += 1
            s.note = `Волна ${s.wave}!`
          } else if (s.cleared.length >= 3) {
            s.won = true
            s.note = 'Все волны отражены.'
          }
        }
      }
      if (id === 'hold') {
        s.note = 'Огонь задержан.'
        advance()
        return
      }
      if (id.startsWith('shot_')) {
        const tid = id.slice(5)
        const t = s.foes.find((f) => f.id === tid && f.hp > 0)
        if (!t) return
        t.hp = Math.max(0, t.hp - 5)
        s.note = `Выстрел по ${tid}: осталось ${t.hp}.`
        if (t.hp === 0) {
          s.cleared.push(tid)
          s.note = `${tid} уничтожен.`
        }
        advance()
        if (!s.lost && s.foes.every((f) => f.hp <= 0) && !s.reserve.length && s.cleared.length >= 3) {
          s.won = true
          s.note = 'Все волны отражены.'
        }
      }
    },
  )
}

/** Tiny capture line: approach, jump the foe, reach the crown. */
export function board() {
  const N = 5
  return api(
    {
      cells: ['●', '', '○', '', ''],
      captured: false,
      won: false,
      lost: false,
      note: 'Обязательный бой: подойдите и перепрыгните.',
    },
    (s) => {
      const board = [s.cells.map((c, i) => (c ? c : i === N - 1 ? '☆' : ''))]
      const me = s.cells.indexOf('●')
      const actions = []
      if (!s.won && !s.lost && me >= 0) {
        const mid = me + 1
        const land = me + 2
        const canJump =
          land < N && s.cells[mid] === '○' && s.cells[land] === ''
        if (canJump) actions.push({ id: 'jump', label: 'Захват' })
        if (me > 0 && s.cells[me - 1] === '') actions.push({ id: 'left', label: 'Влево' })
        if (me < N - 1 && s.cells[me + 1] === '') {
          actions.push({ id: 'right', label: 'Вправо' })
        }
        if (!actions.length) actions.push({ id: 'pass', label: 'Пас' })
      }
      return {
        title: 'Доска',
        goal: 'Перепрыгните врага и займите корону',
        status: s.note,
        metric: `Клетка ${Math.max(0, s.cells.indexOf('●')) + 1}/${N}`,
        board,
        actions,
      }
    },
    (s, id) => {
      const me = s.cells.indexOf('●')
      if (me < 0) return
      const moveTo = (to) => {
        s.cells[to] = '●'
        s.cells[me] = ''
      }
      if (id === 'left') {
        moveTo(me - 1)
        s.note = 'Тихий ход влево.'
      } else if (id === 'right') {
        moveTo(me + 1)
        s.note = 'Тихий ход вправо.'
      } else if (id === 'jump') {
        const mid = me + 1
        const land = me + 2
        s.cells[mid] = ''
        moveTo(land)
        s.captured = true
        s.note = 'Захват выполнен.'
      } else if (id === 'pass') {
        s.note = 'Ход пропущен.'
      }
      if (s.captured && s.cells[N - 1] === '●' && !s.cells.includes('○')) {
        s.won = true
        s.note = 'Корона взята после захвата.'
      }
    },
  )
}
