// Chrome acceptance for optional batched transforms and resource replacement.
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const require=createRequire(new URL('../tools/package.json',import.meta.url))
const {chromium}=require('playwright-core')
const {build}=require('esbuild')
const dir=fileURLToPath(new URL('../web/2d/',import.meta.url))
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
const errors=[]
try {
  let expected,original
  for(const [name,fn] of [['paint','createPaint'],['gl-frame','createGLFrame'],['gpu-frame','createGPUFrame'],['paint','createPaint']]){
    const {outputFiles,metafile}=await build({absWorkingDir:dir,stdin:{contents:
      `export {createFrame} from './frame.mjs';export {${fn} as render} from './${name}.mjs'`,resolveDir:dir},
      write:false,bundle:true,globalName:'gfx',metafile:true})
    assert.deepEqual(Object.keys(metafile.inputs).sort(),['frame.mjs',name+'.mjs','<stdin>'].sort())
    if(name==='paint'){
      if(original)assert.equal(outputFiles[0].text,original)
      original=outputFiles[0].text
    }
    const page=await browser.newPage()
    page.on('pageerror',e=>errors.push(String(e)))
    page.on('console',e=>{if(e.type()==='error')errors.push(e.text())})
    await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:'<!DOCTYPE html><body>'}))
    await page.goto('http://localhost/')
    await page.addScriptTag({content:outputFiles[0].text})
    const images=await page.evaluate(async backend=>{
      function surface(n) {
        const c=document.createElement('canvas')
        c.width=c.height=n
        return c
      }
      function tile(a,b){
        const c=surface(4), ctx=c.getContext('2d')
        ctx.fillStyle=a;ctx.fillRect(0,0,4,4)
        ctx.fillStyle=b;ctx.fillRect(0,0,2,4)
        return c
      }
      const canvas=surface(32), output=surface(32).getContext('2d')
      const renderer=await gfx.render(canvas,[tile('#fc6','#f64'),tile('#0cf','#07a')])
      const frame=gfx.createFrame(5000),results=[]
      for(let i=0;i<3;i++){
        if(i===1)renderer.replace(1,tile('#9f6','#693'))
        if(i===2 && backend==='gl-frame'){
          const ext=canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
          const until=type=>new Promise((ok,fail)=>{
            const timer=setTimeout(()=>fail(Error(type+' timeout')),5000)
            canvas.addEventListener(type,()=>{clearTimeout(timer);ok()},{once:true})
          })
          const lost=until('webglcontextlost')
          ext.loseContext()
          await lost
          if(!renderer.lost)throw Error('WebGL loss missed')
          const restored=until('webglcontextrestored')
          setTimeout(()=>ext.restoreContext(),100)
          await restored
          if(renderer.lost)throw Error('WebGL restoration missed')
        }
        if(i===2)canvas.width=40
        frame.reset()
        frame.sprite(0,0,32,32)
        frame.sprite(4,4,16,16,{page:1,flipX:true,opacity:0.5,clip:[6,4,12,12]})
        frame.sprite(12,12,16,16,{pivotX:0.5,pivotY:0.5,rotation:Math.PI/2,g:0.5,flipY:true})
        renderer.draw(frame)
        output.clearRect(0,0,32,32)
        output.drawImage(canvas,0,0)
        results.push(Array.from(output.getImageData(0,0,32,32).data))
      }
      for(const count of [1000,5000]){
        frame.reset()
        for(let i=0;i<count;i++)frame.sprite(i%32,(i>>5)%32,2,2,{filter:'linear'})
        renderer.draw(frame)
      }
      renderer.dispose()
      return results
    },name)
    assert.notDeepEqual(images[0],images[1])
    expected??=images
    const delta=images.map((v,i)=>Math.max(...v.map((x,k)=>Math.abs(x-expected[i][k]))))
    console.log(name,delta)
    assert.ok(delta.every(d=>d<=2))
    await page.close()
  }
  assert.deepEqual(errors,[])
} finally {await browser.close()}
