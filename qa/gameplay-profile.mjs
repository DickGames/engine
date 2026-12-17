import {execFileSync} from 'node:child_process'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {createEffects} from '../web/gameplay/effects.mjs'
import {createActions} from '../web/gameplay/actions.mjs'
import {chooseUtility} from '../web/gameplay/decisions.mjs'
import {createAbilities} from '../web/gameplay/abilities.mjs'

function trace(ticks){
  const sim=createActions(), book=createAbilities({energy:9,maxEnergy:10,regen:1})
  for (const actor of ['b','a'])
    sim.start(actor,{sequence:[{action:'serve',ticks,locks:['desk']},{action:'exit',ticks:1}]})
  const spec={cost:4,cooldown:2}
  book.reserve('1','serve',spec)
  book.cancel('1')
  const result=[book.snapshot().energy]
  book.reserve('2','serve',spec)
  book.commit('2')
  for(let i=0;i<2*ticks+2;i++){
    book.tick(1)
    result.push(book.snapshot().energy)
    for(const e of sim.tick(1))result.push([e.tick,e.actor,e.type,e.action].join(' '))
  }
  result.push(chooseUtility([{id:'wait',score:1},{id:'serve',score:1},{id:'leave',score:8,allowed:false}]).choice)
  const fx=createEffects(),period=ticks+1
  for(const [id,kind,amount] of [['z','fire',3],['a','heal',2],['b','damage',1]])
    fx.apply({id,kind,source:'pier',duration:period*3,period,amount})
  assert.deepEqual(fx.step(ticks),[])
  const restored=createEffects()
  restored.restore(fx.snapshot())
  const events=restored.step()
  restored.apply({id:'water',kind:'wet',source:'rain',duration:period})
  events.push(...restored.step(period*2))
  for(const e of events)result.push([e.at,e.id,e.source,e.effect,e.kind,e.amount].join(' '))
  return result.join('|')
}
const dir=await mkdtemp('target/gameplay-profile.')
try{
  const args=['--edition','2021','-O','qa/gameplay-profile.rs','-o']
  execFileSync('rustc',[...args,dir+'/probe'])
  execFileSync('rustc',[...args,dir+'/probe.wasm','--crate-type=cdylib','--target=wasm32-unknown-unknown'])
  const bytes=await readFile(dir+'/probe.wasm')
  for(const ticks of [1,2,3,10]){
    const expected=trace(ticks)
    const native=execFileSync(dir+'/probe',[String(ticks)]).toString()
    const {instance:{exports:w}}=await WebAssembly.instantiate(bytes)
    const p=w.probe(ticks)
    const wasm=Buffer.from(w.memory.buffer,p+4,new DataView(w.memory.buffer).getUint32(p,true)).toString()
    assert.equal(native,expected)
    assert.equal(wasm,expected)
    console.log('JS, Rust, wasm32',ticks,expected)
  }
}finally{await rm(dir,{recursive:true,force:true})}
