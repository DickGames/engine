import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {serveRoots} from './http.mjs'
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({channel:'chrome'})
const root=resolve(process.argv[2]??'captures/gameplay')
const {server,port}=await serveRoots({run:root})
const errors=[]
async function open(name,width,height){
  const page=await browser.newPage({viewport:{width,height},hasTouch:true})
  page.on('pageerror',err=>errors.push(err.message))
  page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())})
  await page.goto(`http://127.0.0.1:${port}/run/${name}/`)
  assert.ok(await page.evaluate(()=>!!globalThis.game),errors.join('\n'))
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  return page
}
const state=p=>p.evaluate(()=>globalThis.game.state())
try{
  const p=await open('cafe',1024,820)
  await p.locator('#order').focus()
  await p.keyboard.press('Enter')
  await p.waitForFunction(()=>game.state().tick>=2)
  await p.locator('#storm').click()
  await p.locator('#shift').click()
  await p.keyboard.press('Escape')
  const paused=await state(p)
  assert.equal(paused.paused,true)
  assert.equal(paused.phase,'market')
  assert.equal(paused.actor,'Лея')
  await p.reload()
  await p.waitForTimeout(320)
  assert.deepEqual(await state(p),paused)
  await p.locator('#pause').click()
  await p.locator('#cancel').click()
  assert.deepEqual((await state(p)).locks,{})
  await p.locator('#order').click()
  const m=await open('cafe',390,844)
  await m.locator('#order').tap()
  await m.waitForFunction(()=>game.state().phase==='cook')
  await m.screenshot({path:root+'/mobile.png'})
  await p.screenshot({path:root+'/storm.png'})
  for(const [page,coins] of [[p,9],[m,11]]){
    await page.waitForFunction(()=>game.state().phase==='won',null,{timeout:30000})
    assert.equal((await state(page)).accounts.cafe.coins,coins)
    assert.equal((await state(page)).accounts.guest.items.soup,1)
    await page.waitForTimeout(350)
    await page.locator('#order').tap()
    assert.equal((await state(page)).phase,'idle')
  }
  await p.screenshot({path:root+'/cafe.png'})
  console.log('Chrome cafe: storm, reassignment, replay, pause, cancel, mobile, delivery, new shift')
  if(!process.argv.includes('--cafe-only')){
    const d=await open('draughts',960,540)
    const tap=async(x,y)=>{
      const b=await d.locator('canvas').boundingBox()
      await d.touchscreen.tap(b.x+b.width*x/320,b.y+b.height*y/180)
    }
    await tap(38,40)
    assert.equal((await state(d)).bot,true)
    await tap(277,68)
    await d.keyboard.press('l')
    assert.equal((await state(d)).difficulty,'hard')
    assert.equal((await state(d)).style,'aggressive')
    await tap(115,67)
    await tap(97,85)
    await d.keyboard.press('Escape')
    await d.waitForTimeout(750)
    assert.equal((await state(d)).paused,true)
    assert.equal((await state(d)).botMoves,0)
    await d.keyboard.press('Escape')
    await d.waitForFunction(()=>game.state().botMoves===1,null,{timeout:3000})
    assert.equal((await state(d)).turn,0)
    await d.waitForTimeout(280)
    await d.screenshot({path:root+'/draughts.png'})
    await d.keyboard.press('b')
    assert.equal((await state(d)).bot,false)
    await d.keyboard.press('r')
    assert.equal((await state(d)).botMoves,0)
    console.log('Chrome draughts: human move, pause, bot move, handoff, restart')
  }
  assert.deepEqual(errors,[])
} finally {await browser.close();server.close()}
