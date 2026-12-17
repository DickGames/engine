import { projectIso, depthSort, carryPoint } from '../../web/gameplay/isometric.mjs'
import { place, demolish } from '../../web/gameplay/building.mjs'
import { createGrid } from '../../web/2d/path.mjs'

const TW = 32
const TH = 16
const EL = 8

/** @returns {{won:boolean,steps:number,events:string[],state:object}} */
function out(won, steps, events, state) {
  return { won: !!won, steps, events, state }
}

function costsFrom(build) {
  const costs = new Uint8Array(build.width * build.height)
  costs.fill(1)
  for (const i of build.blocked) costs[i] = 0
  return costs
}

/**
 * Headless isometric bridge: rotating floor change, build/demolish re-routes, stable draw order.
 * @returns {{won:boolean,steps:number,events:string[],state:object}}
 */
export function bridge() {
  const events = []
  let steps = 0
  const nav = createGrid(4, 3)
  let build = { width: 4, height: 3, blocked: [], exits: [[0, 3]] }

  const routeOpen = nav.path(0, 3, costsFrom(build))
  events.push(`route open ${routeOpen.join('>')}`)
  steps++

  // Pier on the short corridor; height-3 grid keeps a lower-row bypass.
  const pier = place(build, { cells: [1] })
  build = pier.grid
  const routeBuilt = nav.path(0, 3, costsFrom(build))
  events.push(`route built ${routeBuilt.join('>')}`)
  steps++

  // Rotating platform carries the hero onto the upper floor.
  const oldPlat = { x: 1, y: 0, angle: 0 }
  const newPlat = { x: 1, y: 0, angle: Math.PI / 2 }
  const carried = carryPoint({ x: 1.5, y: 0 }, oldPlat, newPlat)
  const floor = { from: 0, to: 1, carried }
  events.push(`floor ${floor.from}->${floor.to}`)
  steps++

  const objects = [
    { id: 'deck0', x: 0, y: 0, z: 0 },
    { id: 'pier', x: 1, y: 0, z: 0 },
    { id: 'deck1', x: 2, y: 0, z: 1 },
    { id: 'hero', x: carried.x, y: carried.y, z: floor.to },
    { id: 'goal', x: 3, y: 0, z: 0 },
  ]
  const draw = depthSort(objects)
  const geometry = objects.map((o) => {
    const p = projectIso(o.x, o.y, o.z, TW, TH, EL)
    return { id: o.id, x: p.x, y: p.y, z: o.z }
  })
  events.push(`draw ${draw.map((o) => o.id).join('>')}`)
  steps++

  build = demolish(build, pier.receipt)
  const routeClear = nav.path(0, 3, costsFrom(build))
  events.push(`route clear ${routeClear.join('>')}`)
  steps++

  const near = (a, b) => Math.abs(a - b) < 1e-9
  const won =
    routeOpen.join() === '0,1,2,3' &&
    routeBuilt.length > routeOpen.length &&
    !routeBuilt.includes(1) &&
    routeClear.join() === routeOpen.join() &&
    near(carried.x, 1) &&
    near(carried.y, 0.5) &&
    draw.length === objects.length &&
    build.blocked.length === 0

  return out(won, steps, events, {
    routes: { open: routeOpen, built: routeBuilt, clear: routeClear },
    floor,
    draw: draw.map((o) => o.id),
    geometry,
    blocked: [...build.blocked],
  })
}
