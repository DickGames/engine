// Compare the same Godot export with temporary and disk-backed browser contexts.
// Retain all HTTP requests, including worklets absent from Resource Timing.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const [baseline,...runs]=process.argv.slice(2).map(path=>JSON.parse(readFileSync(path)))
assert.equal(runs.length,2)
const hashes=Object.fromEntries(['index.wasm','index.js','index.pck','scene.mjs'].map(name=>{
  assert.match(baseline.hashes[name],/^[a-f0-9]{64}$/)
  return [name,baseline.hashes[name]]
}))
assert.deepEqual(runs.map(r=>r.persistent),[false,true])
const profiles=runs.map(run=>{
  assert.equal(run.chrome,baseline.chrome)
  for(const [name,hash] of Object.entries(hashes))assert.equal(run.hashes[name],hash,name)
  assert.ok(run.samples.length>=2&&run.samples.length%2===0)
  const samples=run.samples.map(({name,cache,requests,resources,bytes,times},i)=>{
    assert.equal(name,'godot')
    assert.equal(cache,i%2?'warm':'cold')
    assert.equal(times.length,baseline.samples[0].times.length)
    assert.equal(bytes,resources.reduce((n,r)=>n+r.transfer,0))
    const wasm=resources.filter(r=>r.path==='/godot/index.wasm')
    assert.equal(wasm.length,1)
    const network=requests.filter(r=>r.path===wasm[0].path)
    assert.equal(network.length,wasm[0].transfer>0?1:0)
    if(network.length){
      assert.equal(network[0].status,200)
      assert.equal(network[0].bodyBytes,wasm[0].encoded)
    }
    if(cache==='cold')assert.equal(network.length,1)
    return {cache,bytes,wasm:wasm[0],requests}
  })
  return {persistent:run.persistent,samples}
})
console.log(JSON.stringify({chrome:baseline.chrome,hashes,profiles},null,2))
