import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {hash,journal} from '../examples/breakwater/rules.mjs'
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core')
const root=resolve(process.argv[2])
const browser=await chromium.launch({channel:'chrome'})
try {
  for(const [width,height,pack] of [[1100,740,false],[390,844,false],[850,550,true]]){
    if(pack&&process.argv.includes("--standalone"))continue
    const errors=[]
    const page=await browser.newPage({viewport:{width,height},hasTouch:true})
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async r=>{
      const u=new URL(r.request().url())
      if(u.origin!=='http://localhost')return r.abort()
      const file=u.pathname.slice(1)||'index.html'
      const body=await readFile(join(root,pack?'pack/playgama':'breakwater',file)).catch(()=>null)
      if(!body)return r.fulfill({status:404})
      return r.fulfill({body,contentType:file.endsWith('.html')?'text/html':file.endsWith('.json')?'application/json':'text/javascript'})
    })
    await page.goto('http://localhost/')
    const ready=()=>page.waitForFunction(()=>{
      const c=document.getElementById('game')
      if(!globalThis.game?.state||!c)return false
      const b=c.getBoundingClientRect()
      return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===c
    },null,{timeout:12000})
    await ready()
    if(pack)assert.equal(await page.evaluate(()=>!!globalThis.MauriGames),true)
    const state=()=>page.evaluate(()=>globalThis.game.state())
    const tap=async i=>{
      const box=await page.locator('#game').boundingBox()
      await page.touchscreen.tap(box.x+((i%8)+.5)*box.width/8,box.y+((i>>3)+.5)*box.height/8)
    }
    console.log(width,pack,(await state()).status)
    const actions=[41,25,8,0,3,20,14]
    await tap(57);await tap(41)
    assert.equal((await state()).preview.next.boat,42)
    await page.locator('#cancel').click({timeout:2000})
    assert.equal((await state()).turn,0)
    for(const [i,to] of actions.entries()){
      await tap((await state()).boat)
      await tap(to)
      const n=(await state()).preview?.next
      assert.ok(n,JSON.stringify(await state()))
      await page.locator('#confirm').click({timeout:2000})
      if(i===0){await page.reload();await ready()}
      assert.equal((await state()).hash,hash(n))
      await page.waitForTimeout(360)
    }
    assert.equal((await state()).status,'won')
    await page.locator('#replay').click({timeout:2000})
    await page.waitForFunction(()=>!globalThis.game.state().replaying,null,{timeout:9000})
    assert.equal((await state()).hash,hash(journal(actions)))
    await page.locator('#restart').click()
    assert.equal((await state()).turn,0)
    await page.keyboard.press('p')
    assert.equal((await state()).paused,true)
    await page.locator('#resume').click({timeout:2000})
    assert.equal((await state()).paused,false)
    assert.deepEqual(errors,[])
    console.log('won / replay / restart / pause OK',width)
    await page.close()
  }
}finally{await browser.close()}
