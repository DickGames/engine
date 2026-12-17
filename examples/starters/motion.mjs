/** Turn-based motion genre starters: platformer, racing, cards, puzzle. */

function clone(v) {
  return JSON.parse(JSON.stringify(v))
}

function blank(rows, cols) {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''))
}

function session(initial, { paint, moves, apply }) {
  let state = clone(initial)

  function view() {
    const v = paint(state)
    const actions = state.won || state.lost ? [] : moves(state)
    return {
      title: v.title,
      goal: v.goal,
      status: v.status,
      metric: v.metric,
      board: v.board,
      actions,
      won: !!state.won,
      lost: !!state.lost,
    }
  }

  function act(id) {
    if (typeof id !== 'string' || !id) throw new Error('invalid command')
    if (state.won || state.lost) throw new Error('invalid command')
    const allowed = moves(state)
    if (!allowed.some((a) => a.id === id)) throw new Error('invalid command')
    apply(state, id)
  }

  function snapshot() {
    return clone(state)
  }

  function restore(snap) {
    if (snap == null || typeof snap !== 'object') throw new Error('invalid snapshot')
    state = clone(snap)
    return snapshot()
  }

  return { view, act, snapshot, restore }
}

/** Jump the pit, land on the far ledge, reach the flag. */
export function platformer() {
  const W = 8
  const H = 5
  const FLOOR = 3
  const solid = (x) => (x >= 0 && x <= 2) || (x >= 5 && x <= 7)

  return session(
    { x: 0, y: FLOOR, air: 0, won: false, lost: false, steps: 0 },
    {
      paint(s) {
        const board = blank(H, W)
        for (let x = 0; x < W; x++) {
          if (solid(x)) board[FLOOR + 1][x] = '⬛'
          else board[FLOOR + 1][x] = '🕳️'
        }
        board[FLOOR][7] = '🏁'
        if (!s.lost) board[s.y][s.x] = '🧍'
        return {
          title: 'Платформер',
          goal: 'Перепрыгните яму и дойдите до флага.',
          status: s.won
            ? 'Флаг взят!'
            : s.lost
              ? 'Упали в яму.'
              : s.air > 0
                ? 'В прыжке — держите курс.'
                : 'На опоре.',
          metric: `Шаг ${s.steps} · x=${s.x}`,
          board,
        }
      },
      moves(s) {
        const out = []
        if (s.x > 0) out.push({ id: 'left', label: 'Влево' })
        if (s.x < W - 1) out.push({ id: 'right', label: 'Вправо' })
        if (s.air === 0) out.push({ id: 'jump', label: 'Прыжок' })
        return out.slice(0, 6)
      },
      apply(s, id) {
        s.steps++
        if (id === 'jump') {
          s.air = 3
          s.y = Math.max(0, FLOOR - 1)
          return
        }
        const dx = id === 'left' ? -1 : 1
        s.x += dx
        if (s.air > 0) {
          s.air--
          if (s.air === 0) {
            if (solid(s.x)) {
              s.y = FLOOR
              if (s.x === 7) s.won = true
            } else {
              s.lost = true
              s.y = FLOOR + 1
            }
          }
          return
        }
        if (!solid(s.x)) {
          s.lost = true
          s.y = FLOOR + 1
          return
        }
        s.y = FLOOR
        if (s.x === 7) s.won = true
      },
    },
  )
}

/** Pick the safe outer line, brake into B, clear A→B→C. */
export function racing() {
  const cps = ['A', 'B', 'C']

  return session(
    {
      route: null,
      idx: 0,
      cleared: [],
      braked: false,
      won: false,
      lost: false,
      steps: 0,
      note: 'Выберите линию старта.',
    },
    {
      paint(s) {
        const board = blank(5, 7)
        for (let x = 0; x < 7; x++) {
          board[1][x] = s.route === 'inner' ? '🛣️' : '·'
          board[3][x] = s.route === 'outer' ? '🛣️' : '·'
        }
        board[2][3] = '⚠️'
        const lane = s.route === 'inner' ? 1 : s.route === 'outer' ? 3 : 2
        const carX = Math.min(6, s.cleared.length * 2)
        board[lane][carX] = '🏎️'
        for (let i = 0; i < cps.length; i++) {
          board[0][1 + i * 2] = s.cleared.includes(cps[i]) ? '✅' : cps[i]
        }
        return {
          title: 'Гонка',
          goal: 'Внешняя линия, тормоз на B, три контрольные.',
          status: s.won
            ? 'Финиш! Круг закрыт.'
            : s.lost
              ? s.note
              : s.note,
          metric: `КП ${s.cleared.length}/3 · шаг ${s.steps}`,
          board,
        }
      },
      moves(s) {
        if (!s.route) {
          return [
            { id: 'outer', label: 'Внешняя' },
            { id: 'inner', label: 'Внутренняя' },
          ]
        }
        if (s.idx >= cps.length) return []
        return [
          { id: 'cruise', label: 'Газ' },
          { id: 'brake', label: 'Тормоз' },
        ]
      },
      apply(s, id) {
        s.steps++
        if (!s.route) {
          s.route = id
          if (id === 'inner') {
            s.lost = true
            s.note = 'Внутренний резак — удар о конус.'
            return
          }
          s.note = 'Внешняя линия. КП A.'
          return
        }
        const cp = cps[s.idx]
        const braking = id === 'brake'
        if (cp === 'B') {
          if (!braking) {
            s.lost = true
            s.note = 'Срыв в повороте B без торможения.'
            return
          }
          s.braked = true
          s.note = `Тормоз на ${cp}.`
        } else {
          s.note = braking ? `Лишний тормоз на ${cp}.` : `Проход ${cp}.`
        }
        s.cleared.push(cp)
        s.idx++
        if (s.idx >= cps.length) {
          if (s.route === 'outer' && s.braked && s.cleared.length === 3) {
            s.won = true
            s.note = 'Финиш.'
          } else {
            s.lost = true
            s.note = 'Круг не засчитан.'
          }
        }
      },
    },
  )
}

/** Deal, then win two tricks with Ace then Nine. */
export function cards() {
  const rank = { A: 14, K: 13, Q: 12, J: 11, '9': 9, '7': 7 }

  return session(
    {
      phase: 'deal',
      hand: [],
      opp: [],
      trick: [],
      wonTricks: 0,
      won: false,
      lost: false,
      steps: 0,
      note: 'Сдайте карты.',
    },
    {
      paint(s) {
        const board = blank(4, 6)
        board[0][0] = '👔'
        for (let i = 0; i < s.opp.length; i++) board[0][2 + i] = '🂠'
        for (let i = 0; i < s.trick.length; i++) {
          board[1][2 + i] = s.trick[i].card
        }
        board[3][0] = '🧑'
        for (let i = 0; i < s.hand.length; i++) board[3][2 + i] = s.hand[i]
        return {
          title: 'Карты',
          goal: 'Выиграйте две взятки: туз, затем девятка.',
          status: s.won
            ? 'Две взятки ваши.'
            : s.lost
              ? s.note
              : s.note,
          metric: `Взятки ${s.wonTricks}/2 · шаг ${s.steps}`,
          board,
        }
      },
      moves(s) {
        if (s.phase === 'deal') return [{ id: 'deal', label: 'Сдать' }]
        if (s.phase === 'play') {
          return s.hand.map((c) => ({
            id: `play-${c}`,
            label: c === 'A' ? 'Туз' : c === '9' ? 'Девятка' : c,
          }))
        }
        return []
      },
      apply(s, id) {
        s.steps++
        if (id === 'deal') {
          s.hand = ['A', '9']
          s.opp = ['K', '7']
          s.phase = 'play'
          s.note = 'Ход ваш — бейте старше.'
          return
        }
        const card = id.slice('play-'.length)
        const oc = s.opp.reduce((best, c) => (rank[c] > rank[best] ? c : best))
        s.opp = s.opp.filter((c) => c !== oc)
        s.hand = s.hand.filter((c) => c !== card)
        s.trick = [
          { who: 'p1', card },
          { who: 'p2', card: oc },
        ]
        const win = rank[card] > rank[oc]
        if (win) {
          s.wonTricks++
          s.note = `Взятка за ${card} против ${oc}.`
        } else {
          s.lost = true
          s.note = `${card} слабее ${oc}.`
          return
        }
        if (s.hand.length === 0) {
          if (s.wonTricks >= 2) s.won = true
          else {
            s.lost = true
            s.note = 'Мало взяток.'
          }
        }
      },
    },
  )
}

/** Key → open → loot. Force without key fails. */
export function puzzle() {
  return session(
    {
      hasKey: false,
      doorOpen: false,
      treasure: false,
      won: false,
      lost: false,
      steps: 0,
      note: 'Ключ лежит у входа.',
    },
    {
      paint(s) {
        const board = blank(4, 6)
        board[1][0] = s.hasKey ? '' : '🔑'
        board[1][2] = s.doorOpen ? '🚪' : '🔒'
        board[1][4] = s.treasure ? '' : '💎'
        board[3][s.treasure ? 4 : s.doorOpen ? 2 : s.hasKey ? 1 : 0] = '🧙'
        return {
          title: 'Головоломка',
          goal: 'Ключ, дверь, клад — по порядку.',
          status: s.won
            ? 'Клад у вас.'
            : s.lost
              ? s.note
              : s.note,
          metric: `Шаг ${s.steps}`,
          board,
        }
      },
      moves(s) {
        const out = []
        if (!s.hasKey) out.push({ id: 'getKey', label: 'Ключ' })
        if (!s.doorOpen) {
          out.push({ id: 'open', label: 'Открыть' })
          out.push({ id: 'force', label: 'Взломать' })
        }
        if (s.doorOpen && !s.treasure) out.push({ id: 'loot', label: 'Клад' })
        return out.slice(0, 6)
      },
      apply(s, id) {
        s.steps++
        if (id === 'getKey') {
          s.hasKey = true
          s.note = 'Ключ в руке.'
          return
        }
        if (id === 'open') {
          if (!s.hasKey) {
            s.lost = true
            s.note = 'Без ключа замок не поддаётся.'
            return
          }
          s.doorOpen = true
          s.note = 'Дверь открыта.'
          return
        }
        if (id === 'force') {
          s.lost = true
          s.note = 'Шум привлёк стражу.'
          return
        }
        if (id === 'loot') {
          if (!s.doorOpen) {
            s.lost = true
            s.note = 'Дверь всё ещё закрыта.'
            return
          }
          s.treasure = true
          s.won = true
          s.note = 'Клад взят.'
        }
      },
    },
  )
}
