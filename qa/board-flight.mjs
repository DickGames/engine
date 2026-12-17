import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const require=createRequire(new URL('../tools/package.json',import.meta.url))
const {chromium}=require('playwright-core')
const {build}=require('esbuild')
const browser=await chromium.launch({channel:'chrome'})
const errors=[]
try {
  for(const name of ['draughts','flight']){
    const {outputFiles,metafile}=await build({entryPoints:[fileURLToPath(new URL('../examples/'+name+'/main.mjs',import.meta.url))],write:false,bundle:true,metafile:true})
    const inputs=Object.keys(metafile.inputs)
    assert.ok(inputs.every(path=>!/(wasm|webgl|webgpu|multiplayer|tilemap)/.test(path)))
    const page=await browser.newPage({hasTouch:true,viewport:{width:640,height:360}})
    page.on('pageerror',e=>errors.push(String(e)))
    await page.setContent('<style>*{margin:0}canvas{width:100%}</style><canvas id=game width=320 height=180></canvas>')
    await page.addScriptTag({content:outputFiles[0].text})
    const state=()=>page.evaluate(()=>globalThis.game.state())
    const tap=async(x,y)=>{
      const b=await page.locator('canvas').boundingBox()
      await page.touchscreen.tap(b.x+x*b.width/320,b.y+y*b.height/180)
    }
    if(name==='draughts'){
      await tap(115,67)
      assert.equal((await state()).selected,17)
      await tap(97,85)
      await page.waitForFunction(()=>globalThis.game.state().turn===1,null,{timeout:2000})
      await page.waitForTimeout(300)
      await page.keyboard.press('Escape')
      assert.equal((await state()).paused,true)
      await tap(97,121)
      assert.equal((await state()).selected,null)
      await page.keyboard.press('Escape')
      assert.equal((await state()).paused,false)
      await page.waitForTimeout(250)
      const prev=await state()
      await page.waitForTimeout(500)
      assert.equal((await state()).frames,prev.frames)
    } else {
      await page.keyboard.press('Space')
      await page.waitForFunction(()=>globalThis.game.state().tick>2,null,{timeout:2000})
      await page.keyboard.press('t')
      assert.equal((await state()).theme,'night')
    }
    await page.evaluate(()=>{
      for(let i=0;i<20;i++)globalThis.game.restart()
      globalThis.game.dispose()
    })
    await page.close()
    console.log(name,inputs)
  }
  assert.deepEqual(errors,[])
} finally {await browser.close()}
