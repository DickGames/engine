// Read-only, JSON-only inspection for CLI and MCP. Never loads the game's scripts.
import {createMission} from './mission.mjs'
import {createMindBoard} from './mind.mjs'
import {trace,firstDivergence} from './convoy.mjs'
import {createStats} from './stats.mjs'
import {createComponents} from './components.mjs'
import {createInventory} from './inventory.mjs'
import {createMarket} from './economy.mjs'
import {createQuest} from './quests.mjs'
import {createActions} from './actions.mjs'
import {sense,createMemory} from './perception.mjs'
import {chooseUtility} from './decisions.mjs'
import {planGoal} from './planner.mjs'
import {createSimulation} from './clock.mjs'

function bound(n,max,label){
  if(!Number.isSafeInteger(n)||n<0||n>max)throw RangeError('Invalid '+label)
  return n
}

// The caller owns persistence. Compare the input revision before applying the
// whole edit on a private copy. A rejected change never escapes as a partial edit.
function components(op,d,hash){
  const store=createComponents(d.definitions)
  if(d.snapshot)store.restore(d.snapshot)
  else for(const [id,data] of Object.entries(d.entities??{}))store.spawn(id,data)
  const revision=snapshot=>hash(JSON.stringify([d.definitions,snapshot]))
  const prior=store.snapshot()
  const resolve=(value,next)=>value?.then ? value.then(next) : next(value)
  return resolve(revision(prior),before=>{
  if(op!=='entity.inspect'){
    if(!d.expectedRevision||before!==d.expectedRevision)throw Error('Stale entity revision')
    if(op==='entity.undo')store.restore(d.previous)
    else store.patch(d.id,d.change)
  }
  const snapshot=store.snapshot()
  return resolve(op==='entity.inspect'?before:revision(snapshot),revision=>({revision,snapshot,entity:store.get(d.id),explanation:store.explain(d.id),
    ...(op==='entity.inspect'?{}:{previous:prior})}))
  })
}

export function gameplay({op,data:d},hash){
  if(!d||typeof d!=='object'||Array.isArray(d)||JSON.stringify(d).length>262144)throw TypeError('Expected bounded gameplay data')
  switch(op){
    case 'mission.preview':{
      bound(d.config.width,512,'width')
      bound(d.config.height,512,'height')
      const sim=createMission(d.config)
      if(d.snapshot)sim.restore(d.snapshot)
      return sim.preview(d.intent)
    }
    case 'convoy.trace':{
      bound(d.inputs.length,50,'inputs')
      const states=trace(d.inputs,d.start)
      return {states,mismatch:d.expected?firstDivergence(d.expected,states):null}
    }
    case 'npc.history':{
      const board=createMindBoard({historyLimit:d.snapshot.historyLimit})
      for(const actor of d.actors??[])board.register(actor)
      board.restore(d.snapshot)
      return {history:board.explain(d.query)}
    }
    case 'entity.inspect':
    case 'entity.patch':
    case 'entity.undo':return components(op,d,hash)
    case 'stat.explain':{
      const stats=createStats(d.base,d.formulas)
      if(d.snapshot)stats.restore(d.snapshot)
      for(const modifier of d.modifiers??[])stats.add(modifier)
      if(d.ticks!==undefined)stats.tick(bound(d.ticks,100000,'ticks'))
      return {snapshot:stats.snapshot(),value:stats.value(d.stat),explanation:stats.explain(d.stat)}
    }
    case 'inventory.inspect':{
      const bag=createInventory(d.catalog,d.limits)
      if(d.snapshot)bag.restore(d.snapshot)
      return {snapshot:bag.snapshot(),available:Object.fromEntries(Object.keys(d.catalog).map(id=>[id,bag.available(id)]))}
    }
    case 'market.preview':{
      const market=createMarket(d.accounts)
      if(d.snapshot)market.restore(d.snapshot)
      const {buyer,seller,item,quantity,unitPrice}=d
      return {receipt:market.trade(buyer,seller,item,quantity,unitPrice),snapshot:market.snapshot()}
    }
    case 'quest.inspect':{
      const quest=createQuest(d.nodes,d.start)
      if(d.snapshot)quest.restore(d.snapshot)
      const facts=d.facts??[]
      if(d.choice!==undefined)quest.choose(d.choice,facts)
      return {snapshot:quest.snapshot(),choices:quest.choices(facts)}
    }
    case 'action.explain':
    case 'action.cancel':
    case 'action.simulate':{
      const runtime=createActions()
      if(d.snapshot)runtime.restore(d.snapshot)
      for(const [actor,plan] of Object.entries(d.plans??{}))runtime.start(actor,plan)
      const steps=bound(d.ticks??(op==='action.simulate'?1:0),2048,'ticks')
      const events=steps?runtime.tick(steps):[]
      if(op==='action.cancel')events.push(...runtime.cancel(d.actor))
      const snapshot=runtime.snapshot()
      const actors=d.actor?[d.actor]:Object.keys(snapshot.actors).sort()
      return {snapshot,events,actors:actors.map(actor=>runtime.explain(actor))}
    }
    case 'npc.perception':{
      const hidden=new Set(d.occluded??[])
      const hits=d.targets.flatMap(target=>sense(d.observer,[target],{...d.options,blocked:()=>hidden.has(target.id)}))
      const memory=createMemory({ttl:d.ttl??30})
      if(d.memory)memory.restore(d.memory)
      const tick=bound(d.tick??0,Number.MAX_SAFE_INTEGER,'tick')
      memory.observe(tick,hits)
      return {hits,known:memory.recall(tick),memory:memory.snapshot()}
    }
    case 'npc.plan':
      if(!Array.isArray(d.actions)||d.actions.length>128)throw RangeError('Expected <=128 available actions')
      return planGoal(d.facts,d.goal,d.actions,{maxNodes:bound(d.maxNodes??512,4096,'maxNodes')})
    case 'npc.explain':return chooseUtility(d.options)
    case 'world.simulate':{
      const clock=createSimulation()
      if(d.snapshot)clock.restore(d.snapshot)
      for(const item of d.schedule??[])clock.schedule(item)
      const events=clock.advance(d.to)
      return {events,snapshot:clock.snapshot()}
    }
    default:throw Error('Unknown gameplay operation')
  }
}
