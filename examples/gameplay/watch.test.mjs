import test from 'node:test'
import assert from 'node:assert/strict'
import {createWatch,chooseCrossing,guardStats} from './watch.mjs'
import {createCooperation,commitEffects} from '../../web/gameplay/cooperation.mjs'
import {createCampaign} from '../../web/gameplay/campaign.mjs'
import {createCustody} from '../../web/gameplay/custody.mjs'
import {createInfluence} from '../../web/gameplay/influence.mjs'
import {createSenses} from '../../web/gameplay/senses.mjs'
import {createMindBoard} from '../../web/gameplay/mind.mjs'

test('aura, authenticated owner, cover, forecast, failed turn rollback and retry',()=>{
  const area=createInfluence(4)
  area.place('tower',{x:1,y:0,team:'red'})
  area.place('ada',{x:0,y:0,team:'red'})
  area.attach('tower',{id:'signal',radius:2,team:'red',modifiers:[{id:'buff',stat:'power',op:'add',amount:3}]})
  const power=guardStats(area,'ada',{power:2}).value('power')
  assert.equal(power,5)
  area.move('tower',{x:9,y:1})
  assert.equal(guardStats(area,'ada',{power:2}).value('power'),2)
  const watch=createWatch({width:5,height:1,cover:[{x:2,y:0}],actors:[
    {id:'ada',owner:'p1',team:'red',hp:6,ap:5,x:0,y:0,initiative:2,power},
    {id:'enemy',owner:'p2',team:'blue',hp:6,ap:5,x:4,y:0,initiative:1}
  ]})
  const req={generation:1,seq:1,intent:{actor:'ada',owner:'p1',type:'attack',target:'enemy',version:0}}
  const start=watch.snapshot()
  assert.throws(()=>watch.submit('p2',req),/turn/)
  assert.throws(()=>watch.submit('p1',{...req,intent:{...req.intent,version:4}}))
  const forecast=watch.forecast('p1',req.intent)
  assert.deepEqual(watch.snapshot(),start)
  const result=watch.submit('p1',req)
  assert.equal(result.ack,1)
  assert.deepEqual(result.receipt,forecast.receipt)
  assert.equal(result.receipt.hit.damage,2)
  assert.throws(()=>watch.submit('p1',req))
})

test('search uses projected probabilities and legal crossings only',()=>{
  for(const eastChance of [0,.1,.9,1]){
    const view={open:['east','west'],eastChance}
    assert.equal(chooseCrossing(view,73),eastChance>.5?'west':'east')
  }
  assert.equal(chooseCrossing({open:['west'],eastChance:0},11),'west')
  assert.equal(chooseCrossing({open:[],eastChance:0},11),null)
})

test('a guard hears through a shut gate, transfers a lead and loses the trail',()=>{
  const senses=createSenses({cellSize:4,ttl:10}),board=createMindBoard()
  const guard={id:'a',position:[0,2],direction:[1,0],range:30,hearing:40,fov:Math.PI}
  const fsm={initial:'patrol',transitions:[{from:'patrol',event:'report',to:'search'},{from:'search',event:'lost',to:'patrol'}]}
  const first=board.register({id:'a',fsm}),second=board.register({id:'b',fsm})
  senses.setObstacle({id:'gate',min:[4,1],max:[5,3],opacity:1,attenuation:.5})
  senses.setSource({id:'thief',position:[10,2],light:1,noise:1})
  assert.deepEqual(senses.listSight(guard),[])
  const hits=senses.listSound(guard)
  senses.remember('a',2,hits)
  first.patchContext({lead:hits[0].id})
  second.patchContext(first.context())
  second.send('report')
  const saved=structuredClone(board.snapshot())
  board.restore(saved)
  assert.equal(board.get('b').context().lead,'thief')
  assert.equal(board.get('b').fsmState(),'search')
  if(!senses.recall('a',13).length)board.get('b').send('lost')
  assert.equal(board.get('b').fsmState(),'patrol')
})

test('two workers deliver a unique quest reward atomically across scenes',()=>{
  const crew=createCooperation({fuel:2}),items=createCustody()
  const story=createCampaign({scenes:['dock','hill'],actors:{ada:{scene:'dock',inventory:[]}},
    capacity:1,rewards:{pass:{item:'pass',flags:['gate'],reputation:2}}})
  items.registerLocation({id:'dock'})
  items.registerActor({id:'ada',locationId:'dock'})
  const holder={kind:'hand',actorId:'ada',hand:'main'}
  items.spawnItem({instanceId:'lantern',defId:'lamp',holder})
  crew.begin({id:'lift',actors:['ada','bob'],resources:['crate'],ticks:2,costs:{fuel:2}})
  crew.join('lift','ada');crew.join('lift','bob')
  const all=[crew,story,items]
  const deliver=()=>commitEffects(all,()=>{
    assert.equal(crew.advance(2)[0].type,'complete')
    story.resolveQuest('ada',{rewardsClaimed:{pass:true}})
    return items.spawnItem({instanceId:'pass',defId:'pass',holder,ownerId:'ada'})
  })
  const before=all.map(x=>x.snapshot())
  assert.throws(deliver,/maxSlots/)
  assert.deepEqual(all.map(x=>x.snapshot()),before)
  assert.ok(items.drop({actorId:'ada',itemId:'lantern'}).ok)
  assert.ok(deliver().ok)
  story.transferActor('ada','hill')
  assert.ok(story.facts('ada').includes('gate'))
  assert.equal(items.listItems(holder).length,1)
  assert.equal(crew.snapshot().balances.fuel,0)
})
