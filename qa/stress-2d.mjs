// Scenario F: camera pan over 64×64, moving 1000/5000 sprites, create/draw/dispose cycles.
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const require=createRequire(new URL('../tools/package.json',import.meta.url))
const {chromium}=require('playwright-core')
const {build}=require('esbuild')
const dir=fileURLToPath(new URL('../web/2d/',import.meta.url))
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
try{
  for(const [name,fn] of [['paint','createPaint'],['gl-frame','createGLFrame'],['gpu-frame','createGPUFrame']]){
    const {outputFiles,metafile}=await build({absWorkingDir:dir,stdin:{contents:
      `export {createFrame} from './frame.mjs';export {createCamera} from './camera.mjs';export {${fn} as render} from './${name}.mjs'`,resolveDir:dir},
      write:false,bundle:true,globalName:'gfx',metafile:true})
    assert.deepEqual(Object.keys(metafile.inputs).sort(),['camera.mjs','frame.mjs',name+'.mjs','<stdin>'].sort())
    const page=await browser.newPage()
    const errors=[]
    page.on('pageerror',e=>errors.push(String(e)))
    page.on('console',e=>{if(e.type()==='error')errors.push(e.text())})
    await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:'<!DOCTYPE html><body>'}))
    await page.goto('http://localhost/')
    await page.addScriptTag({content:outputFiles[0].text})
    await page.evaluate(async()=>{
      function surface(n){
        const c=document.createElement('canvas')
        c.width=c.height=n
        return c
      }
      function tile(){
        const c=surface(4),ctx=c.getContext('2d')
        ctx.fillStyle='#fc6';ctx.fillRect(0,0,4,4)
        ctx.fillStyle='#f64';ctx.fillRect(0,0,2,4)
        return c
      }
      function snap(canvas,out){
        out.clearRect(0,0,64,64)
        out.drawImage(canvas,0,0)
        return Array.from(out.getImageData(0,0,64,64).data)
      }
      function fill(frame,cam,count,t){
        frame.reset()
        for(let i=0;i<count;i++){
          const wx=cam.x-16+((i+t)%32)
          const wy=cam.y-16+(((i*7)+t)%32)
          const v=cam.worldToVirtual(wx,wy)
          frame.sprite(v.x,v.y,2,2)
        }
      }
      const canvas=surface(64),out=surface(64).getContext('2d'),atlas=tile()
      const frame=gfx.createFrame(5000)
      for(let cycle=0;cycle<20;cycle++){
        const renderer=await gfx.render(canvas,[atlas])
        const cam=gfx.createCamera({width:64,height:64})
        cam.setPosition(cycle%64,(cycle*3)%64)
        fill(frame,cam,1000,cycle)
        renderer.draw(frame)
        const a=snap(canvas,out)
        cam.pan(1,1)
        fill(frame,cam,5000,cycle+1)
        renderer.draw(frame)
        const b=snap(canvas,out)
        if(a.every((v,i)=>v===b[i]))throw Error('content unchanged at cycle '+cycle)
        renderer.dispose()
      }
    })
    assert.deepEqual(errors,[])
    console.log(name,'OK')
    await page.close()
  }
}finally{await browser.close()}
