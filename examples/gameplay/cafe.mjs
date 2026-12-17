// One deterministic order. Replay stores only commands and the simulation clock.
import {createActions} from '../../web/gameplay/actions.mjs'
import {createMarket} from '../../web/gameplay/economy.mjs'
import {assignRoles} from '../../web/gameplay/social.mjs'
import {planGoal} from '../../web/gameplay/planner.mjs'
import {visibility} from '../../web/gameplay/weather.mjs'

const menu=[
  {id:'pantry',requires:{open:true},effects:{fish:true},cost:1},
  {id:'market',effects:{fish:true},cost:3},
  {id:'cook',requires:{fish:true},effects:{soup:true,fish:false},cost:1},
  {id:'serve',requires:{soup:true},effects:{served:true,soup:false},cost:1},
]
const staff=[
  {id:'Лея',skills:{kitchen:4,delivery:2}},
  {id:'Мирон',skills:{kitchen:1,delivery:4}},
]
const duration={pantry:32,market:42,cook:36,serve:28}
export function createShift(save){
  const actions=createActions()
  const market=createMarket({
    cafe:{coins:4,items:{}},guest:{coins:8,items:{}},
    pantry:{coins:0,items:{fish:1}},market:{coins:0,items:{fish:1}},
  })
  const journal=[], events=[]
  let tick=0, rain=false, absent=false, phase='idle', actor=null, plan=[], elapsed=0, total=0
  function begin(){
    const {cafe,guest}=market.snapshot().accounts
    const facts={open:!rain,fish:!!cafe.items.fish,soup:!!cafe.items.soup,served:!!guest.items.soup}
    plan=planGoal(facts,{served:true},menu).steps
    if(facts.served){phase='won';actor=null;return}
    phase=plan[0]
    const team=absent?staff.slice(0,1):staff
    const role=phase==='cook'?'kitchen':'delivery'
    actor=assignRoles(team,[{id:phase,role}])[0].agent
    const sight=visibility({rain:rain?5:0,heat:0,windX:0,windY:0})
    elapsed=0
    total=duration[phase]+(role==='delivery'?2*(10-sight):0)
    actions.start(actor,{action:phase,ticks:total,locks:[phase]})
  }
  function command(op){
    if(!['order','storm','shift','cancel'].includes(op))throw Error('Unknown command')
    if(phase==='won'||(phase==='idle'&&op==='cancel')||(actor&&op==='order'))return false
    if(journal.length>=512)throw Error('Shift command limit')
    journal.push([tick,op])
    if(op==='storm')rain=!rain
    if(op==='shift')absent=!absent
    if(op==='order')begin()
    else if(actor&&(op==='cancel'||(rain&&phase==='pantry')||(absent&&actor==='Мирон'))){
      events.push(...actions.cancel(actor))
      actor=null;phase='idle';plan=[];elapsed=0;total=0
      if(op!=='cancel')begin()
    }
    return true
  }
  function step(){
    if(!actor)return
    tick++
    elapsed++
    const changes=actions.tick()
    events.push(...changes)
    if(!changes.some(e=>e.type==='finish'))return
    if(phase==='serve')market.trade('guest','cafe','soup',1,8)
    else if(phase==='cook')market.craft('cafe',{fish:1},{soup:1})
    else market.trade('cafe',phase,'fish',1,phase==='market'?3:1)
    begin()
  }
  function advance(to){
    if(!Number.isSafeInteger(to)||to<tick||to>40000)throw Error('Invalid replay time')
    while(tick<to){
      if(!actor)throw Error('Replay advances idle shift')
      step()
    }
  }
  if(save!==undefined){
    if(save?.version!==1||!Array.isArray(save.journal)||save.journal.length>512)throw Error('Invalid shift')
    for(const [at,op] of save.journal){
      advance(at)
      if(!command(op))throw Error('Rejected replay command')
    }
    advance(save.tick)
  }
  return {step,command,
    save:()=>({version:1,tick,journal:structuredClone(journal)}),
    state:()=>({limit:journal.length>=512,tick,phase,actor,plan:[...plan],rain,closed:rain,absent,
      progress:total?elapsed/total:0,accounts:market.snapshot().accounts,
      events:structuredClone(events),locks:actions.snapshot().locks}),
  }
}
