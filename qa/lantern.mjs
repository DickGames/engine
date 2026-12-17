import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
import {readFile, mkdir} from 'node:fs/promises'
import {join,dirname,extname} from 'node:path'
import assert from 'node:assert/strict'
import {route} from '../examples/lantern/route.mjs'

const types={
  '.html':'text/html',
  '.js':'text/javascript',
  '.mjs':'text/javascript',
  '.json':'application/json',
  '.png':'image/png',
  '.css':'text/css',
  '.wasm':'application/wasm',
}
const output=process.argv[2]||'captures/lantern-qa'
const entry=process.argv[3]||'captures/lantern/index.html'
const root=dirname(entry)
await mkdir(output,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
try{
  await Promise.all([false,true].map(async touch=>{
    const p=await browser.newPage({viewport:touch?{width:390,height:844}:{width:1100,height:740},hasTouch:touch})
    const errors=[]
    p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url())
      if(u.origin!=='http://127.0.0.1')return r.abort()
      const file=u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1))
      if(!file||file.split('/').some(s=>s===''||s==='.'||s==='..'))return r.abort()
      const bytes=await readFile(join(root,file)).catch(()=>null)
      return bytes
        ?r.fulfill({body:bytes,contentType:types[extname(file)]||'application/octet-stream'})
        :r.abort()
    })
    const state=()=>p.evaluate(()=>game.state())
    const ready=()=>p.waitForFunction(()=>{
      const canvas=document.querySelector('main canvas')
      if(!globalThis.game||!canvas)return false
      const r=canvas.getBoundingClientRect()
      return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===canvas
    },null,{timeout:15000})
    const shot=name=>p.screenshot({path:join(output,(touch?'touch-':'keys-')+name+'.png')})
    await p.goto('http://127.0.0.1/');await ready()
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await shot('port')
    await p.locator('#pause').click()
    await p.keyboard.press('ArrowUp')
    assert.equal((await state()).turn,0)
    await p.keyboard.press('p')
    for(const id of ['keeper','port-gate-hut','chest','hut-gate-port','port-gate-pine','herb','pine-gate-cave','cave-crab','cave-crab','crystal','cave-gate-pine','pine-gate-port','lamp']){
      const s=await state(),target=s.objects.find(o=>o.id===id)
      assert.ok(target,id)
      if(touch){
        const b=await p.locator('canvas').boundingBox()
        await p.touchscreen.tap(b.x+(target.x+.5)*b.width/20,b.y+(target.y+.5)*b.height/12)
        await p.waitForFunction(t=>game.state().walking===0 && (game.state().turn>t||game.state().won),s.turn,{timeout:5000})
      }else{
        for(const move of route(s,target.x,target.y))
          await p.keyboard.press('Arrow'+move[0].toUpperCase()+move.slice(1))
      }
      if(id==='chest'){
        const saved=await state()
        assert.ok(saved.inventory.includes('sword'))
        await p.reload();await ready()
        assert.deepEqual(await state(),saved)
      }
      if(id==='pine-gate-cave')await shot('cave')
    }
    const finish=await state()
    assert.ok(finish.won)
    await shot('win')
    await p.locator('#restart').click()
    assert.equal((await state()).turn,0)
    await p.locator('#coast').click()
    await p.waitForFunction(()=>game.state().coast)
    const cross=async steps=>{
      const start=(await state()).x
      if(touch){
        const b=await p.locator('canvas').boundingBox()
        await p.touchscreen.tap(b.x+(10.5+steps)*b.width/20,b.y+6.5*b.height/12)
      }else for(let i=0;i<steps;i++)await p.keyboard.press('ArrowRight')
      await p.waitForFunction(x=>game.state().x===x,start+steps,{timeout:2500})
      assert.ok((await state()).loaded<=9)
    }
    await cross(1)
    assert.ok((await state()).gathered)
    await cross(1)
    assert.ok((await state()).bridge)
    await cross(8);await cross(9);await cross(9)
    const saved=await state()
    await p.reload();await ready()
    assert.deepEqual(await state(),saved)
    await shot('coast')
    await cross(8)
    assert.ok((await state()).won)
    await p.keyboard.press('e')
    await p.waitForFunction(()=>!game.state().coast)
    await p.reload();await ready()
    assert.equal((await state()).turn,0)
    await p.evaluate(()=>game.dispose())
    assert.deepEqual(errors,[])
    console.log(touch?'touch':'keyboard','won',finish.turn,finish.hp)
    await p.close()
  }))
}finally{await browser.close()}
