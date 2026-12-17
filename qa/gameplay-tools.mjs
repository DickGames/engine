import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {nativeBinary} from '../tools/fixtures/mauri.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const root = '.'
const bin = nativeBinary()

function run(args, input) {
  return execFileSync(bin, args, {
    cwd: repo,
    input,
    stdio: ["pipe","pipe","pipe"],
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 32 * 1024 * 1024,
  })
}

function raw(args) {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {name: 'gameplay', arguments: args},
  }
  return JSON.parse(run(['mcp', root], JSON.stringify(request) + '\n'))
}

function call(args) {
  const reply = raw(args)
  assert.ok(!reply.result?.isError, reply.result?.content?.[0]?.text)
  return JSON.parse(reply.result.content[0].text)
}

function cli(args) {
  return JSON.parse(run(['call', 'gameplay', root, JSON.stringify(args)]))
}

function fails(args, pattern) {
  const reply = raw(args)
  assert.equal(reply.result.isError, true)
  assert.match(reply.result.content[0].text, pattern)
  try {
    cli(args)
    assert.fail('expected CLI failure')
  } catch (error) {
    assert.match(String(error.stderr || error.message), pattern)
  }
}

const plan = {action: 'walk', ticks: 2}
const first = call({op: 'action.simulate', data: {plans: {hero: plan}, ticks: 1}})
assert.deepEqual(cli({op: 'action.simulate', data: {plans: {hero: plan}, ticks: 1}}), first)
assert.equal(first.snapshot.tick, 1)
assert.equal(first.actors[0].status, 'running')
assert.deepEqual(
  first.events.map(e => e.type + ':' + e.action),
  ['start:walk'],
)

const resumed = call({op: 'action.simulate', data: {snapshot: first.snapshot, ticks: 1}})
assert.deepEqual(
  resumed.events.map(e => e.type + ':' + e.action),
  ['finish:walk'],
)
assert.equal(resumed.actors[0].status, 'idle')
assert.equal(resumed.snapshot.tick, 2)

const door = call({
  op: 'npc.plan',
  data: {
    facts: {hasKey: false},
    goal: {doorOpen: true},
    actions: [
      {id: 'getKey', requires: {hasKey: false}, effects: {hasKey: true}, cost: 2},
      {id: 'open', requires: {hasKey: true, doorOpen: false}, effects: {doorOpen: true}, cost: 1},
    ],
  },
})
assert.equal(door.status, 'found')
assert.deepEqual(door.steps, ['getKey', 'open'])
assert.equal(door.cost, 3)

const sight = call({
  op: 'npc.perception',
  data: {
    observer: {id: 'guard', position: [0, 0], direction: [1, 0]},
    targets: [{id: 'thief', position: [8, 0], light: 1, noise: 1}],
    options: {range: 20, hearing: 20, fov: Math.PI / 2},
    occluded: ['thief'],
    ttl: 10,
    tick: 0,
  },
})
assert.deepEqual(sight.hits.map(h => h.kind), ['sound'])
assert.equal(sight.known[0].id, 'thief')
assert.ok(sight.memory)

const world = call({
  op: 'world.simulate',
  data: {
    schedule: [
      {id: 'b', at: 3, actor: 'npc', payload: {n: 2}},
      {id: 'a', at: 3, actor: 'npc', payload: {n: 1}},
    ],
    to: 3,
  },
})
assert.deepEqual(world.events.map(e => e.id), ['a', 'b'])
const later = call({
  op: 'world.simulate',
  data: {
    snapshot: world.snapshot,
    schedule: [{id: 'c', at: 5, actor: 'boss', payload: null}],
    to: 5,
  },
})
assert.deepEqual(later.events.map(e => e.id), ['c'])
assert.equal(later.snapshot.tick, 5)

const pick = call({
  op: 'npc.explain',
  data: {
    options: [
      {id: 'patrol', score: 3},
      {id: 'attack', score: 9},
      {id: 'flee', score: 50, allowed: false, reason: 'cornered'},
    ],
  },
})
assert.equal(pick.choice, 'attack')
assert.deepEqual(pick.excluded.map(e => e.id), ['flee'])

fails({op: 'action.simulate', data: {ticks: -1}}, /Invalid ticks/)
fails(
  {op: 'action.simulate', data: {snapshot: {version: 2, tick: 0, locks: {}, actors: {}, plans: {}}}},
  /Unsupported snapshot version/,
)
fails({op: 'npc.plan', data: {facts: {}, goal: {}, actions: 'x'}}, /Expected <=128 available actions/)
fails(
  {op: 'npc.perception', data: {observer: null, targets: [{id: 't', position: [1, 0]}]}},
  /must be an entity object/,
)
fails({op: 'world.simulate', data: {to: -1}}, /Expected non-negative integer/)
fails({op: 'npc.explain', data: {options: null}}, /options must be an array/)
fails({op: 'missing', data: {}}, /Invalid op for gameplay/)
fails({op: 'action.simulate', data: null}, /Invalid type for gameplay\.data/)

const spec={id:'ally',definitions:{guard:{conflicts:['merchant']},merchant:{}}}
const inspected=call({op:'entity.inspect',data:{...spec,entities:{ally:{guard:{}}}}})
const edit={...spec,snapshot:inspected.snapshot,expectedRevision:inspected.revision,change:{remove:['guard'],add:{merchant:{}}}}
const patched=call({op:'entity.patch',data:edit})
assert.deepEqual(patched.explanation.components,['merchant'])
fails({op:'entity.patch',data:{...edit,snapshot:patched.snapshot}},/Stale entity revision/)
const original=call({op:'entity.undo',data:{...spec,snapshot:patched.snapshot,expectedRevision:patched.revision,previous:patched.previous}})
assert.equal(original.revision,inspected.revision)
assert.equal(call({op:'stat.explain',data:{base:{speed:10},stat:'speed',modifiers:[{id:'ice',op:'multiply',amount:.5,stat:'speed'}]}}).value,5)
assert.equal(call({op:'inventory.inspect',data:{catalog:{key:{weight:1,volume:1}}}}).available.key,0)
const quest=call({op:'quest.inspect',data:{start:'a',choice:'yes',nodes:{a:{choices:[{id:'yes',to:'b'}]},b:{terminal:true,reward:'key'}}}})
assert.ok(quest.snapshot.rewardsClaimed.key)
const deal=call({op:'market.preview',data:{accounts:{a:{coins:4,items:{}},b:{coins:1,items:{fish:1}}},buyer:'a',seller:'b',item:'fish',quantity:1,unitPrice:3}})
assert.equal(deal.snapshot.accounts.a.coins,1)
console.log('Gameplay CLI and MCP: simulation, perception, plans, entity patch/undo, economy, inventory, quests')

const convoyArgs={op:'convoy.trace',data:{inputs:[[1,1],[1,0]]}}
assert.deepEqual(call(convoyArgs),cli(convoyArgs))
assert.equal(call(convoyArgs).states[1][1],2)
const preview={op:'mission.preview',data:{config:{width:3,height:1,actors:[
 {id:'a',owner:'a',team:'red',hp:6,ap:4,x:0,y:0,power:5,initiative:6},
 {id:'b',owner:'b',team:'blue',hp:4,ap:2,x:2,y:0,power:1,initiative:1}
]},intent:{type:'attack',actor:'a',owner:'a',version:0,target:'b'}}}
assert.deepEqual(call(preview),cli(preview))
assert.ok(call(preview).receipt.hit.damage>=4)
const {createMindBoard}=await import('../web/gameplay/mind.mjs')
const minds=createMindBoard(),mindSpec={id:'watch',fsm:{initial:'off',transitions:[{from:'off',to:'alert',event:'noise'}]}}
minds.register(mindSpec).send('noise')
const history={op:'npc.history',data:{actors:[mindSpec],snapshot:minds.snapshot()}}
assert.deepEqual(call(history),cli(history))
assert.equal(call(history).history[0].actor,'watch')
console.log('Convoy, mission preview and NPC history passed via CLI and MCP')
