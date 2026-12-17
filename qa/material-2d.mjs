import assert from 'node:assert/strict'
import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
import {readFile} from 'node:fs/promises'

const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  await page.route('**/*',async route=>{
    const file=new URL(route.request().url()).pathname.slice(1)
    if(!file)return route.fulfill({contentType:'text/html',body:'<canvas width="32" height="24"></canvas>'})
    if(!['material','mixer','extensions','surfaces','shapes','gpu-timer'].includes(file))return route.abort()
    await route.fulfill({contentType:'text/javascript',body:await readFile('web/2d/'+file+'.mjs')})
  })
  await page.goto('http://127.0.0.1/')
  const result=await page.evaluate(async()=>{
    const {createSurface,drawView}=await import('/surfaces')
    const {createShapes,orderSprites}=await import('/shapes')
    const {createExtensions}=await import('/extensions')
    const {createMaterialPass,createMaterialFramebuffer}=await import('/material')
    const {createMixer}=await import('/mixer')
    const width=32,height=24
    const s=createSurface({width,height})
    const plugins=createExtensions()
    plugins.install([{id:'map',api:1,setup(surface){
      surface.pass(ctx=>{
        const shapes=createShapes(ctx)
        for(const layer of orderSprites([{z:1,fill:'red'},{z:0,fill:'green'}]))
          shapes.circle(10,10,10,layer)
        drawView(ctx,[20,0,10,10],c=>{
          shapes.mask([[0,0],[10,0],[10,10],[0,10]],()=>{c.fillStyle='blue';c.fillRect(-5,-5,20,20)})
        })
      })
      return ()=>surface.dispose()
    }}],s)
    const gl=document.querySelector('canvas').getContext('webgl2')
    const input=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,input)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,s.image)
    const target=createMaterialFramebuffer(gl,width,height)
    const pass=createMaterialPass(gl,`#version 300 es
      precision highp float;
      in vec2 v_uv;
      uniform sampler2D u_image;
      out vec4 frag;
      void main(){frag=texture(u_image,v_uv).bgra;}`)
    const {createGpuTimer}=await import('/gpu-timer')
    const timer=createGpuTimer(gl)
    timer.begin('swizzle')
    pass.draw({width,height,input,output:target.framebuffer})
    timer.end()
    gl.bindFramebuffer(gl.FRAMEBUFFER,target.framebuffer)
    const pixel=(x,y)=>{
      const bytes=new Uint8Array(4)
      gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
      return Array.from(bytes)
    }
    const pixels=[pixel(10,10),pixel(25,5),pixel(31,5)]
    const timing={supported:timer.supported,samples:[]}
    for(let i=0;timer.supported && !timing.samples.length && i<12;i++){
      await new Promise(resolve=>requestAnimationFrame(resolve))
      timing.samples=timer.poll()
    }
    timer.dispose()
    const error=gl.getError()
    pass.dispose();target.dispose();gl.deleteTexture(input)
    plugins.remove('map');plugins.dispose()
    async function peak(x){
      const context=new OfflineAudioContext(2,256,44100)
      const m=createMixer(context)
      const buf=context.createBuffer(1,256,44100)
      buf.getChannelData(0).fill(.5)
      m.play('effects',buf,{x,y:0,radius:8})
      const audio=await context.startRendering()
      m.dispose()
      return Math.max(...audio.getChannelData(1))
    }
    return {pixels,error,timing,near:await peak(0),far:await peak(10)}
  })
  assert.equal(result.error,0)
  assert.deepEqual(result.pixels,[[0,0,255,255],[255,0,0,255],[0,0,0,0]])
  assert.ok(result.near>.1 && result.far===0)
  console.log(JSON.stringify(result))
} finally {await browser.close()}
