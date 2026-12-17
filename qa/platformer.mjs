import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const require=createRequire(new URL('../tools/package.json',import.meta.url))
const {chromium}=require('playwright-core')
const {build}=require('esbuild')

const VIEW_W=320
const VIEW_H=220
/** Pad centers from examples/platformer/main.mjs (UI strip under 320×180). */
const PAD={right:[78,200],jump:[290,200]}

const {outputFiles,metafile}=await build({
  entryPoints:[fileURLToPath(new URL('../examples/platformer/main.mjs',import.meta.url))],
  write:false,
  bundle:true,
  metafile:true,
})
const inputs=Object.keys(metafile.inputs)
assert.ok(inputs.every(p=>!/(tilemap|path\.mjs|wasm|network|multiplayer)/.test(p)))

const browser=await chromium.launch({channel:'chrome'})
const errors=[]
try{
  for(const viewport of [{width:640,height:360},{width:390,height:844}]){
    const page=await browser.newPage({hasTouch:true,viewport})
    page.on('pageerror',e=>errors.push(String(e)))
    await page.setContent('<style>*{margin:0}canvas{width:100%;display:block}</style><canvas id=game></canvas>')
    await page.addScriptTag({content:outputFiles[0].text})
    await page.waitForFunction(()=>globalThis.game?.state,null,{timeout:3000})
    const state=()=>page.evaluate(()=>globalThis.game.state())

    await page.waitForFunction(
      ()=>globalThis.game.state().tick>2&&globalThis.game.state().player.grounded,
      null,
      {timeout:3000},
    )

    await page.keyboard.down('ArrowRight')
    await page.waitForFunction(()=>globalThis.game.state().player.x>12,null,{timeout:3000})
    await page.keyboard.up('ArrowRight')
    assert.ok((await state()).player.x>12)

    await page.waitForFunction(()=>globalThis.game.state().player.grounded,null,{timeout:3000})
    const y0=(await state()).player.y
    await page.keyboard.press('Space')
    await page.waitForFunction(
      y=>!globalThis.game.state().player.grounded||globalThis.game.state().player.y<y,
      y0,
      {timeout:3000},
    )

    await page.keyboard.press('KeyP')
    await page.waitForTimeout(120)
    const frozen=(await state()).tick
    await page.waitForTimeout(450)
    assert.equal((await state()).tick,frozen,'pause must freeze ticks')

    await page.keyboard.press('KeyP')
    await page.waitForFunction(t=>globalThis.game.state().tick>t,frozen,{timeout:3000})

    {
      const s=await page.evaluate(()=>{
        for(let i=0;i<20;i++)globalThis.game.restart()
        return game.state()
      })
      assert.equal(s.tick,0)
      assert.equal(s.won,false)
      assert.equal(s.lost,false)
      assert.equal(s.player.x,12)
      assert.equal(s.player.y,137)
    }

    await page.waitForFunction(
      ()=>globalThis.game.state().tick>1&&globalThis.game.state().player.grounded,
      null,
      {timeout:3000},
    )
    const before=await state()
    const box=await page.locator('#game').boundingBox()
    const pt=(vx,vy)=>({x:box.x+vx*box.width/VIEW_W,y:box.y+vy*box.height/VIEW_H})
    const move=pt(...PAD.right)
    const jump=pt(...PAD.jump)
    const cdp=await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent',{
      type:'touchStart',
      touchPoints:[{x:move.x,y:move.y,id:0},{x:jump.x,y:jump.y,id:1}],
    })
    await page.waitForFunction(x0=>{
      const s=globalThis.game.state()
      return s.player.x>x0 && !s.player.grounded && s.player.y<130
    },before.player.x,{timeout:3000})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    {
      const s=await state()
      assert.ok(
        s.player.x>before.player.x && !s.player.grounded && s.player.y<before.player.y,
        JSON.stringify(s.player),
      )
    }

    await page.evaluate(()=>globalThis.game.dispose())
    await page.close()
    console.log(viewport.width+'x'+viewport.height,'ok',inputs.length)
  }
  assert.deepEqual(errors,[])
}finally{await browser.close()}
