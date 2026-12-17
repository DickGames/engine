import {execFileSync} from 'node:child_process'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {createWorldgen} from '../web/2d/worldgen.mjs'
const dir=await mkdtemp('target/world-profile.')
try{
  const world=createWorldgen({seed:0x6c616e74})
  for(const [x,y,tile] of [[15,8,1],[16,8,5],[-1,-1,-10]]) world.setTile(x,y,tile)
  const parts=[]
  for(const [x,y] of [[-2,3],[-1,-1],[0,0],[1,0],[2,0],[15,15]]){
    const {heights,costs,tiles}=world.chunk(x,y)
    for(const values of [heights,costs,tiles])parts.push(Buffer.from(values.buffer))
  }
  const expected=Buffer.concat(parts)
  const args=['--edition','2021','-O','qa/world-profile.rs','-o']
  execFileSync('rustc',[...args,dir+'/probe'])
  execFileSync('rustc',[...args,dir+'/probe.wasm','--crate-type=cdylib','--target=wasm32-unknown-unknown'])
  const native=execFileSync(dir+'/probe')
  const {instance:{exports:wasm}}=await WebAssembly.instantiate(await readFile(dir+'/probe.wasm'))
  const addr=wasm.probe()
  const browser=Buffer.from(wasm.memory.buffer,addr,expected.length)
  for(const [name,result] of [['native',native],['wasm',browser]]){
    assert.equal(result.length,expected.length)
    const off=expected.findIndex((b,i)=>b!==result[i])
    assert.equal(off,-1,name+' mismatch at byte '+off)
  }
  console.log('World chunks JS + Rust + WASM, 1536 cells, exact bytes',expected.length)
}finally{await rm(dir,{recursive:true,force:true})}
