import {execFileSync,spawnSync} from 'node:child_process'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {step,trace,INITIAL,firstDivergence,snapshot,restore} from '../web/gameplay/convoy.mjs'
const dir=await mkdtemp('target/convoy.')
try{
  const args=['--edition','2021','-O','qa/convoy-profile.rs','-o']
  const bin=dir+'/probe'
  execFileSync('rustc',[...args,bin])
  execFileSync('rustc',[...args,bin+'.wasm','--crate-type=cdylib','--target=wasm32-unknown-unknown'])
  const {instance:{exports:w}}=await WebAssembly.instantiate(await readFile(bin+'.wasm'))
  const read=()=>Array.from({length:9},(_,i)=>w.get(i))
  const native=(state,commands)=>execFileSync(bin,[...state,...commands.flat()].map(String),{encoding:'utf8'}).trim().split('\n').map(s=>JSON.parse(s))
  for(const command of [[1,1],[-1,-1]]){
    let state=INITIAL
    const inputs=[]
    while(!state[8]&&inputs.length<51){inputs.push(command);state=step(state,...command)}
    assert.equal(state[8],command[0]===1?1:2)
    const expected=trace(inputs),actual=native(INITIAL,inputs)
    assert.equal(firstDivergence(expected,actual),null)
    assert.equal(w.restore(...INITIAL),1)
    for(const [i,input] of inputs.entries()){
      assert.equal(w.tick(...input),1)
      assert.deepEqual(read(),expected[i])
    }
    assert.equal(w.tick(...command),0)
    const mid=Math.floor(inputs.length/2)
    assert.equal(w.restore(...expected[mid-1]),1)
    assert.equal(w.restore(0,...INITIAL.slice(1)),0)
    assert.equal(w.tick(...inputs[mid]),1)
    assert.deepEqual(native(read(),inputs.slice(mid+1)),expected.slice(mid+1))
    assert.deepEqual(trace(inputs.slice(mid),restore(snapshot(actual[mid-1]))),actual.slice(mid))
    actual[mid][6]--
    assert.equal(firstDivergence(expected,actual).index,mid)
    console.log('Convoy JS + WASM + native, snapshot handoff and first mismatch',mid,'of',inputs.length,'result',state[8])
  }
  assert.equal(spawnSync(bin,['0',...INITIAL.slice(1).map(String)]).status,2)
}finally{await rm(dir,{recursive:true,force:true})}
