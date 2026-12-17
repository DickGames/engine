import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
const out=process.argv[2]||'target/continued'
await mkdir(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
const errors=[]
const ready=page=>page.waitForFunction(()=>globalThis.game?.state,null,{timeout:7000})
async function open(name){
  const p=await browser.newPage({viewport:{width:860,height:640}})
  p.on('pageerror',e=>{errors.push(String(e));console.error(e.message)})
  p.on('console',m=>{if(m.type()==='error')console.error(m.text())})
  const body=await readFile('target/'+name+'/index.html','utf8')
  await p.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({contentType:'text/html',body}):r.abort())
  await p.goto('http://127.0.0.1/')
  await ready(p)
  return p
}
try{
  const p=await open('dropyard')
  await p.waitForFunction(()=>game.state().ticks>60,null,{timeout:5000})
  const s=await p.evaluate(()=>game.state())
  assert.ok(s.bodies.some(b=>b.sensor))
  assert.ok(s.contacts.length>0)
  await p.keyboard.down('ArrowRight')
  await p.waitForFunction(x=>game.state().x>x+2,s.x,{timeout:3000})
  await p.keyboard.up('ArrowRight')
  await p.keyboard.press('Space')
  await p.locator('canvas').click()
  await p.waitForFunction(()=>game.state().impulses===2,null,{timeout:2000})
  await p.screenshot({path:join(out,'dropyard.png')})
  await p.evaluate(async()=>{for(let i=0;i<3;i++)await game.restart()})
  assert.equal(await p.evaluate(()=>game.state().impulses),0)
  await p.evaluate(()=>game.dispose())
  await p.close()
  console.log('physics',s.ticks,'bodies',s.bodies.length,'contacts',s.contacts.length)
  const actions=[...('R'.repeat(8)+'LLLDDLLLDDLLDDRRR')]
  const keys={R:'ArrowRight',L:'ArrowLeft',D:'ArrowDown'}
  const {instance:{exports:w}}=await WebAssembly.instantiate(await readFile('examples/beacon/target/wasm32-unknown-unknown/release/beacon_run.wasm'))
  w.init(0)
  const hashes=actions.map(a=>{w.input(({R:1,L:0,D:3})[a]);return w.hash()>>>0})
  for(const backend of ['canvas','webgl2','webgpu']){
    const page=await open('beacon-'+backend)
    const hash=()=>page.evaluate(()=>game.state().hash)
    const initial=await hash()
    for(const [i,a] of actions.entries()){
      await page.keyboard.press(keys[a])
      assert.equal(await hash(),hashes[i],backend+' step '+i)
      if(i===10){await page.reload();await ready(page);assert.equal(await hash(),hashes[i])}
    }
    await page.screenshot({path:join(out,'beacon-'+backend+'.png')})
    console.log('beacon',backend,actions.length,await hash())
    await page.keyboard.press('r')
    assert.equal(await hash(),initial)
    await page.close()
  }
  assert.deepEqual(errors,[])
}finally{await browser.close()}
