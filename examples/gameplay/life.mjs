import { createInventory } from '../../web/gameplay/inventory.mjs'
import { resolveAttack } from '../../web/gameplay/combat.mjs'
import { createMarket, quote } from '../../web/gameplay/economy.mjs'
import { place, demolish } from '../../web/gameplay/building.mjs'
import { createWorldgen } from '../../web/2d/worldgen.mjs'
import { sense } from '../../web/gameplay/perception.mjs'

/** @returns {{won:boolean,steps:number,events:string[],state:object}} */
function out(won, steps, events, state) {
  return { won: !!won, steps, events, state }
}

/** Potion, equip, and defeat an enemy via inventory + combat. */
export function rpg() {
  const events = []
  let steps = 0
  const bag = createInventory(
    {
      potion: { weight: 1, volume: 1 },
      sword: { weight: 4, volume: 2, slot: 'hand', durability: 8 },
    },
    { weight: 40, volume: 20 },
  )
  bag.add('potion', 1)
  bag.add('sword', 1)
  bag.equip('sword')
  events.push('equip sword')
  steps++

  let heroHp = 8
  let enemyHp = 9
  const wound = resolveAttack(
    { id: 'enemy', power: 5, ap: 1 },
    { id: 'hero', hp: heroHp, armor: 0 },
  )
  heroHp = Math.max(0, heroHp - wound.damage)
  events.push(...wound.events)
  steps++

  bag.reserve('drink', 'potion', 1)
  bag.consume('drink')
  heroHp += 6
  events.push('drink potion')
  steps++

  while (enemyHp > 0 && steps < 12) {
    const strike = resolveAttack(
      { id: 'hero', power: 4, ap: 2 },
      { id: 'enemy', hp: enemyHp, armor: 1 },
      { cost: 1 },
    )
    enemyHp = Math.max(0, enemyHp - strike.damage)
    bag.wear('sword', 1)
    events.push(...strike.events)
    steps++
  }

  return out(enemyHp === 0 && heroHp > 0, steps, events, {
    heroHp,
    enemyHp,
    bag: bag.snapshot(),
  })
}

/** Buy inputs, craft a good, win on profitable stock. */
export function tycoon() {
  const events = []
  let steps = 0
  const market = createMarket({
    player: { coins: 30, items: {} },
    vendor: { coins: 0, items: { ore: 4, wood: 3 } },
    buyer: { coins: 40, items: {} },
  })
  const orePrice = quote(4, 4, 3)
  const woodPrice = quote(3, 3, 2)
  events.push(`quote ore ${orePrice}`)
  events.push(`quote wood ${woodPrice}`)
  steps++

  const oreDeal = market.trade('player', 'vendor', 'ore', 2, orePrice)
  events.push(`trade ore x${oreDeal.quantity} @${oreDeal.unitPrice}`)
  steps++
  const woodDeal = market.trade('player', 'vendor', 'wood', 1, woodPrice)
  events.push(`trade wood x${woodDeal.quantity} @${woodDeal.unitPrice}`)
  steps++

  const made = market.craft('player', { ore: 2, wood: 1 }, { gear: 1 })
  events.push('craft gear')
  steps++

  const sell = market.trade('buyer', 'player', 'gear', 1, 20)
  events.push(`sell gear @${sell.unitPrice}`)
  steps++

  const snap = market.snapshot()
  const coins = snap.accounts.player.coins
  return out(coins > 30 && snap.accounts.buyer.items.gear === 1, steps, events, {
    market: snap,
    profit: coins - 30,
    made,
  })
}

/** Place with a bypass lane, then demolish a temporary block. */
export function city() {
  const events = []
  let steps = 0
  // height 3 keeps a lower-row bypass when the top corridor is occupied
  let grid = { width: 4, height: 3, blocked: [], exits: [[0, 3]] }

  const scaffold = place(grid, { cells: [1] })
  grid = scaffold.grid
  events.push('place scaffold')
  steps++

  const hall = place(grid, { cells: [5] })
  grid = hall.grid
  events.push('place hall')
  steps++

  grid = demolish(grid, scaffold.receipt)
  events.push('demolish scaffold')
  steps++

  const blocked = new Set(grid.blocked)
  const exitsOpen = grid.exits.every(([a, b]) => !blocked.has(a) && !blocked.has(b))
  // bottom-row cell 4 stays free as the bypass around the hall at 5
  const bypass = !blocked.has(4) && blocked.has(5) && !blocked.has(1)
  const won = exitsOpen && bypass
  return out(won, steps, events, { grid, hall: hall.receipt.cells })
}

/** Seeded chunk + perception: spot the cache on walkable ground. */
export function roguelike() {
  const events = []
  let steps = 0
  const gen = createWorldgen({ seed: 11, size: 8, frequency: 0.12 })
  const chunk = gen.chunk(0, 0)
  events.push(`chunk seed ${gen.seed}`)
  steps++

  let cache = null
  for (let i = 1; i < chunk.costs.length; i++) {
    if (chunk.costs[i] > 0) {
      cache = { x: i % chunk.size, y: (i / chunk.size) | 0 }
      break
    }
  }
  if (!cache) {
    cache = { x: 2, y: 0 }
    gen.setTile(cache.x, cache.y, 2)
  }
  events.push(`cache at ${cache.x},${cache.y}`)
  steps++

  const hero = { id: 'hero', position: [0, 0], direction: [1, 0] }
  const target = {
    id: 'cache',
    position: [cache.x, cache.y],
    light: 1,
    noise: 0.2,
  }
  const hits = sense(hero, [target], {
    range: 16,
    fov: Math.PI * 1.5,
    hearing: 16,
    blocked: (_from, to) => {
      const x = Math.round(to[0])
      const y = Math.round(to[1])
      if (x === cache.x && y === cache.y) return false
      return gen.cost(x, y) === 0
    },
  })
  events.push(`sense ${hits.map((h) => h.kind).join(',') || 'none'}`)
  steps++

  const seen = hits.some((h) => h.id === 'cache' && h.kind === 'sight')
  return out(seen, steps, events, {
    seed: gen.seed,
    cache,
    height: gen.height(cache.x, cache.y),
    tile: gen.tile(cache.x, cache.y),
    hits: hits.map((h) => ({ id: h.id, kind: h.kind, confidence: h.confidence })),
  })
}
