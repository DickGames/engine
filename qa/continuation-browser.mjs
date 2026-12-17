import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
import {genres} from '../tools/starters.mjs'
import {resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {mkdir} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {nativeBinary} from '../tools/fixtures/mauri.mjs'
import {serveRoots} from './http.mjs'
const root=resolve(process.argv[2]),errors=[]
const bin=nativeBinary()
const {server,port}=await serveRoots({run:root})
const browser=await chromium.launch({channel:'chrome'})
const get=p=>p.evaluate(()=>game.state())
async function open(project,width=1024){
  const p=await browser.newPage({viewport:{width,height:850},hasTouch:true})
  p.setDefaultTimeout(9000)
  p.on('pageerror',e=>errors.push(project+' '+e.message))
  p.on('console',m=>{if(m.type()==='error'||m.text().includes('GL_INVALID'))errors.push(project+' '+m.text())})
  await p.goto(`http://127.0.0.1:${port}/run/${project}/`)
  assert.ok(await p.evaluate(()=>!!globalThis.game),project+' '+errors.slice(0,2))
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),project)
  return p
}
const capture=(p,id)=>p.screenshot({path:root+'/'+id+'.png',fullPage:true})
function starter(args){
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'starter',arguments:args}}
  const reply=execFileSync(bin,['mcp',root],{input:JSON.stringify(request)+'\n',encoding:'utf8'})
  return JSON.parse(reply.trim().split('\n').at(-1)).result
}
try{
  await mkdir(root+'/starters',{recursive:true})
  const names=Object.values(genres).flat()
  assert.equal(new Set(names).size,12)
  assert.deepEqual(JSON.parse(starter({}).content[0].text).genres,genres)
  assert.ok(starter({name:names[0],out:'../bad'}).isError)
  for(const [i,name] of names.entries()){
    const out='starters/'+name
    if(!i){
      const res=starter({name,out})
      assert.ok(!res.isError,res.content[0].text)
      assert.ok(starter({name,out}).isError)
    }else execFileSync(bin,['call','starter',root,JSON.stringify({name,out})])
    const p=await open(out,i%2?960:390)
    if(i%2)await p.keyboard.press('1')
    else await p.locator('nav button').first().tap()
    const after=await get(p)
    assert.equal(after.log.length,1,name)
    await p.reload()
    assert.deepEqual(await get(p),after,name)
    if(i===0||i===5)await capture(p,name)
    await p.locator('footer button').first().click()
    assert.equal((await get(p)).log.length,0)
    await p.keyboard.press('1')
    await p.locator('footer button').last().click()
    assert.equal((await get(p)).log.length,0)
    await p.close()
    console.log(name,'input, save, reload, undo, restart')
  }
  const q=await open('quarry')
  await q.keyboard.down('ArrowRight')
  await q.waitForFunction(()=>game.state().hero.x>105)
  await capture(q,'quarry')
  await q.keyboard.down('x')
  await q.waitForFunction(()=>game.state().won)
  await q.keyboard.up('x');await q.keyboard.up('ArrowRight')
  assert.ok((await q.evaluate(()=>game.snapshot())).broken.length>=2)
  await q.reload()
  assert.ok((await get(q)).won)
  await q.setViewportSize({width:390,height:844})
  await q.locator('#reset').tap()
  assert.ok(!(await get(q)).won)
  await q.close()
  const h=await open('harbor')
  await h.waitForFunction(()=>game.state().frame>5)
  await capture(h,'harbor')
  await h.locator('#quality').click()
  assert.equal((await get(h)).quality,false)
  await h.waitForFunction(()=>game.state().frame>10)
  assert.equal(await h.evaluate(()=>document.querySelector('canvas').getContext('webgl2').getError()),0)
  const season=(await get(h)).season
  await h.locator('#season').click()
  assert.notEqual((await get(h)).season,season)
  await h.reload()
  assert.notEqual((await get(h)).season,season)
  await h.locator('#pose').click();await h.locator('#camera').click()
  assert.equal((await get(h)).inset,false)
  assert.equal((await get(h)).crouch,true)
  await h.locator('#shot').click()
  await h.waitForFunction(()=>game.state().shot.camera.mode==='vehicle'&&game.state().shot.subtitles.length)
  assert.ok((await get(h)).mix[0]<.2)
  assert.equal((await get(h)).shot.controls,false)
  await capture(h,'boat')
  await h.locator('#shot').click()
  assert.deepEqual((await get(h)).mix,[1,1,1])
  assert.equal((await get(h)).shot.controls,true)
  assert.equal((await get(h)).shot.camera.mode,'group')
  assert.equal(await h.evaluate(()=>document.querySelector('canvas').getContext('webgl2').getError()),0)
  await h.setViewportSize({width:390,height:844})
  await h.locator('#shot').tap()
  await h.waitForFunction(()=>game.state().shot.controls)
  assert.equal((await get(h)).shot.subtitles.length,0)
  assert.equal((await get(h)).owner,'table')
  assert.ok(await h.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await capture(h,'serve')
  assert.deepEqual(errors.slice(0,4),[])
  console.log('Chrome quarry victory and harbor cameras, season persistence, audio mix, interruption and completion passed')
}finally{await browser.close();server.close()}
