import {createGrid} from '../../web/2d/path.mjs'
import {zones} from './zones.mjs'

const grid = createGrid(20,12)
const directions = {1:'right', '-1':'left',20:'down','-20':'up'}
export function route(state,x,y) {
  if (!Number.isInteger(x)||!Number.isInteger(y)||x<0||x>=20||y<0||y>=12) return []
  const costs=Uint8Array.from(zones[state.zone].rows.join(''),c=>'#~'.includes(c)?0:1)
  const target=y*20+x
  for (const item of state.objects) {
    const i=item.y*20+item.x
    costs[i]=Number(i===target)
  }
  const cells=grid.path(state.y*20+state.x,target,costs)
  return cells.slice(1).map((next,i)=>directions[next-cells[i]])
}
