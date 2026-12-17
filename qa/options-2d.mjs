import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
try {
  let expected
  for(const name of ['fields-js','fields-wasm','sparks']){
    const page=await browser.newPage({viewport:{width:768,height:432}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
    await page.goto(pathToFileURL(resolve('target',name,'index.html')).href)
    const ready=()=>page.waitForFunction(()=>globalThis.game?.state().ready,null,{timeout:4500})
    try{
      await ready()
      await page.waitForTimeout(110)
      if(process.argv[2])await page.screenshot({path:resolve(process.argv[2],name+'.png')})
      if(name==='sparks'){
        await page.mouse.click(250,250)
        await ready()
        await page.keyboard.press('Space')
        assert.equal(await page.evaluate(()=>game.state().paused),true)
      } else {
        const state=()=>page.evaluate(()=>game.state())
        const before=await state()
        await page.mouse.click(360,180)
        await ready()
        assert.notEqual((await state()).origin,before.origin)
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('Space')
        await ready()
        assert.ok((await state()).revision>=before.revision+2)
        await page.waitForTimeout(80)
        const png=await page.locator('canvas').screenshot()
        expected??=png
        assert.ok(expected.equals(png),'Worker pixels differ')
      }
      await page.evaluate(()=>game.dispose())
      assert.deepEqual(errors,[])
      console.log(name,'OK')
    }catch(error){console.error(errors);throw error}
    finally {await page.close()}
  }
} finally {await browser.close()}
