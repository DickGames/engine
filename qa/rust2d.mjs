import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {initial,forecast,hash} from '../examples/breakwater/rules.mjs'
import {CONFIRM,traverseWinTrace} from './breakwater-trace.mjs'
import {createModel} from '../examples/flight/model.mjs'
const output=process.argv[2]??'target'
const wasm=await readFile('target/wasm32-unknown-unknown/release/island_demo.wasm')
const {instance:{exports:ex}}=await WebAssembly.instantiate(wasm)
const actions=[], trace=[]
ex.init(0)
function apply(action,expected){
  if(action==='.')ex.tick()
  else assert.equal(ex.input(action),1)
  assert.equal(ex.hash()>>>0,expected,'action '+action+' #'+actions.length)
  actions.push(action)
  const ptr=ex.render()
  const commands=new Uint8Array(ex.memory.buffer,ptr,ex.count()*36)
  const checksum=commands.reduce((h,b)=>Math.imul(h^b,16777619),2166136261)>>>0
  trace.push([expected,ex.count(),checksum].join(' '))
}
const state=traverseWinTrace((action,expected)=>{
  apply(action,expected)
  if(action===CONFIRM)assert.equal(ex.input(CONFIRM),0)
})
assert.equal(state.status,'won')
const flight=createModel({seed:42})
apply(67,flight.hash())
for(let i=0;i<220;i++){
  if(i%31===0&&!flight.state().lost){flight.flap();apply(64,flight.hash())}
  flight.step()
  apply('.',flight.hash())
}
const native=execFileSync('target/debug/island-trace',{input:actions.join(' '),encoding:'utf8'})
assert.deepEqual(native.trim().split('\n'),trace)
console.log(trace.length,'steps: JS / Rust / WASM state and native / WASM commands OK')
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
try{
  for(const backend of ['canvas','webgl2','webgpu']){
    const errors=[]
    const page=await browser.newPage({viewport:{width:800,height:650}})
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',e=>{if(e.type()==='error')errors.push(e.text())})
    const html=await readFile(output+'/rust-'+backend+'/index.html')
    const report=JSON.parse(await readFile(output+'/rust-'+backend+'/report.json'))
    assert.deepEqual(report.inputs.filter(i=>i.includes('web/2d/')),['web/2d/'+backend+'.mjs'])
    await page.route('http://localhost/**',r=>r.fulfill({body:html,contentType:'text/html'}))
    await page.goto('http://localhost/')
    await page.waitForFunction(()=>globalThis.game,null,{timeout:4000})
    const board=page.locator('#game')
    const rect=await board.boundingBox()
    const click=async(x,y)=>page.mouse.click(rect.x+rect.width*x/320,rect.y+rect.height*y/240)
    await click(50,218)
    await click(50,162)
    await page.keyboard.press('Enter')
    const get=()=>page.evaluate(()=>globalThis.game.state())
    assert.equal((await get()).hash,hash(forecast(initial(),41).next))
    await page.reload()
    await page.waitForFunction(()=>globalThis.game)
    assert.equal((await get()).hash,hash(forecast(initial(),41).next))
    await page.keyboard.press('Tab')
    assert.equal((await get()).mode,1)
    const start=(await get()).hash
    await page.keyboard.press('Space')
    await page.waitForTimeout(200)
    assert.notEqual((await get()).hash,start)
    await page.evaluate(()=>globalThis.game.dispose())
    assert.deepEqual(errors,[])
    await page.close()
    console.log(backend,'OK')
  }
}finally{await browser.close()}
