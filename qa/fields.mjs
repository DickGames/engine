import {createServer} from 'node:http'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {createGrid} from '../web/2d/path.mjs'
import {createWasmField} from '../web/2d/wasm-field.mjs'
import assert from 'node:assert/strict'
const wasm=await readFile(new URL('../target/wasm32-unknown-unknown/release/mauri_grid2.wasm',import.meta.url))
const bridge=await createWasmField(wasm)
for(let n=2;n<35;n++){
  const costs=Uint8Array.from({length:n*n},(_,i)=>(i*17+n)%7)
  const oracle=createGrid(n,n).field(0,costs)
  assert.deepEqual(bridge.field(n,n,0,costs),oracle)
}
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core')
const server=createServer(async(req,res)=>{
  if(req.url==='/')return res.end('<!doctype html><title>Fields</title>')
  if(req.url==='/grid.wasm')return res.writeHead(200,{'Content-Type':'application/wasm'}).end(wasm)
  if(!/^\/(examples\/fields|web\/2d)\/[\w-]+\.mjs$/.test(req.url))return res.writeHead(404).end()
  const content=await readFile(new URL('..'+req.url,import.meta.url))
  res.writeHead(200,{'Content-Type':'text/javascript'}).end(content)
})
const browser=await chromium.launch({channel:'chrome'})
try{
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  const page=await browser.newPage()
  await page.goto('http://127.0.0.1:'+server.address().port)
  const result=await page.evaluate(async()=>{
    const {createFields}=await import('/examples/fields/client.mjs')
    const out=[]
    for(const path of [null,'/grid.wasm']){
      const worker=createFields(path)
      try{
        const costs=Uint8Array.of(1,9,1,1,1,1)
        const stale=worker.field(1,3,2,0,costs).then(()=>false,()=>true)
        worker.invalidate(2)
        if(!await stale)throw Error('Stale field returned')
        for(const n of [6,3])out.push(Array.from(await worker.field(2,n/3===2?3:1,n===6?2:3,0,costs.slice(0,n))))
      }finally{worker.dispose()}
    }
    return out
  })
  assert.deepEqual(result,[[0,9,4,1,2,3],[0,9,10],[0,9,4,1,2,3],[0,9,10]])
  console.log(browser.version(),bridge.stats,result)
}finally{await browser.close();server.close()}
