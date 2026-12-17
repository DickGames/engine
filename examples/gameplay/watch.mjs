// A host passes the authenticated principal separately from the client intent.
// Persist only committed events. Keep forecasts local to the requesting player.
import {createMission} from '../../web/gameplay/mission.mjs'
import {commitEffects} from '../../web/gameplay/cooperation.mjs'
import {createSubstitution,aggregateLegalChoices} from '../../web/gameplay/substitution.mjs'
import {alphaBeta} from '../../web/gameplay/search.mjs'
import {createStats} from '../../web/gameplay/stats.mjs'

export function createWatch(config){
  const mission=createMission(config)
  const seats=createSubstitution({seats:[...new Set(config.actors.map(actor=>actor.owner))].map(owner=>({id:owner,owner}))})
  function intentFor(principal,intent){
    if(!principal||principal!==mission.status().owner)throw Error('Not your turn')
    return {...intent,owner:principal}
  }
  return {
    forecast:(principal,intent)=>mission.preview(intentFor(principal,intent)),
    submit(principal,{generation,seq,intent}){
      const command=intentFor(principal,intent)
      return commitEffects([seats,mission],()=>{
        const result=seats.submit({seatId:principal,owner:principal,generation,seq,actor:'human',type:command.type})
        if(!result.ok)throw Error(result.reason)
        const receipt=mission.apply(command)
        const status=mission.commit()
        return {receipt,status,ack:result.ack}
      })
    },
    snapshot:()=>({mission:mission.snapshot(),seats:seats.snapshot()})
  }
}

// A lookout knows the two possible ambush positions and their prior, never
// the true position. For each hypothesis take the opponent's strongest reply.
export function chooseCrossing(view,seed){
  const votes=aggregateLegalChoices(view,{
    seed,samples:64,
    enumeratePlausibleStates:({eastChance},random)=>[{trap:random()<eastChance?'east':'west'}],
    legalChoices:({open},state)=>{
      const choice=alphaBeta(state,{
        depth:2,maxNodes:8,
        moves:s=>s.route?['wait','ambush']:open,
        play:(s,move)=>s.route?{...s,reply:move}:{...s,route:move},
        evaluate:s=>s.reply==='ambush'&&s.route===s.trap?-3:1
      })
      return choice.move?[choice.move]:[]
    }
  })
  return votes.choices.sort((a,b)=>b.count-a.count)[0]?.choice??null
}

// Rebuild from current sources. A moved emitter may change multiple soldiers.
export function guardStats(index,id,base){
  const stats=createStats(base)
  for(const effect of index.resolve(id))
    stats.add({...effect,id:JSON.stringify([effect.source,effect.id])})
  return stats
}
