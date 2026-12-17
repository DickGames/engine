import {jsRules} from './rules.mjs'
import {jsLayout} from './layout.mjs'
export function model(board,cost){
  const solve=jsRules(cost), path=solve(0,0), list=new Int32Array(6200*3)
  return {solve,path,list,compose:jsLayout(board,path,list)}
}
