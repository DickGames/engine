import {chromium} from 'playwright-core'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const b=await chromium.launch({channel:'chrome'})
try{
  const p=await b.newPage({viewport:{width:1100,height:850},offline:true})
  const errors=[]
  p.on('pageerror',e=>errors.push(String(e)))
  await p.goto(pathToFileURL(process.argv[2] || 'dist/index.html').href)
  for(const v of ['js','rust','phaser','phaser43']){
    await p.click('button[data-key="'+v+'"]')
    await p.waitForFunction(v=>document.querySelector('iframe').src.endsWith('/'+v+'/index.html'),v)
    const f=p.frameLocator('iframe')
    await f.locator('canvas').waitFor({state:'visible',timeout:4500})
    await f.locator('#auto').click()
    await f.locator('#auto').click()
    if(v==='js')await p.screenshot({path:'dist/dashboard.png',fullPage:true})
    assert.equal(await p.locator('tr[data-active]').count(),1)
  }
  await p.setViewportSize({width:390,height:844})
  await p.selectOption('select','rust')
  await p.frameLocator('iframe').locator('canvas').waitFor()
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
  console.log('Offline report passed')
}finally{await b.close()}
