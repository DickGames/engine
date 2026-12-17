import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {litWGSL} from '../web/2d/lit-pass.mjs'

assert.equal(await readFile('crates/two/src/lit.wgsl','utf8'),litWGSL)
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
try {
  const page=await browser.newPage()
  await page.route('**/*',async route=>{
    const file=new URL(route.request().url()).pathname.slice(1)
    if(!file)return route.fulfill({contentType:'text/html',body:'<canvas width="16" height="16"></canvas>'})
    if(!['lit-pass','material','gpu-clock'].includes(file))return route.abort()
    return route.fulfill({contentType:'text/javascript',body:await readFile('web/2d/'+file+'.mjs')})
  })
  await page.goto('http://127.0.0.1/')
  const result=await page.evaluate(async()=>{
    const {createLitGL,createLitPass,packLights}=await import('/lit-pass')
    const {createMaterialPass,createMaterialFramebuffer}=await import('/material')
    const data=packLights({ambient:[.1,.2,.3],lights:[{x:4.5/16,y:4.5/16,radius:.3,power:.5}]})
    const pixels=new Uint8Array(16*16*4).fill(255)
    const gl=document.querySelector('canvas').getContext('webgl2')
    const tex=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,tex)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,16,16,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    const dst=createMaterialFramebuffer(gl,16,16), shader=createLitGL(gl,createMaterialPass)
    shader.draw({width:16,height:16,input:tex,output:dst.framebuffer},data)
    gl.bindFramebuffer(gl.FRAMEBUFFER,dst.framebuffer)
    const bytes=new Uint8Array(pixels.length)
    gl.readPixels(0,0,16,16,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
    if(gl.getError())throw Error('GL readback failed')
    shader.dispose();dst.dispose();gl.deleteTexture(tex)

    const adapter=await navigator.gpu.requestAdapter()
    const {createGpuClock}=await import('/gpu-clock')
    const timestamps=adapter.features.has('timestamp-query')
    const device=await adapter.requestDevice({requiredFeatures:timestamps?['timestamp-query']:[]})
    const timer=createGpuClock(device)
    device.pushErrorScope('validation')
    const format='rgba8unorm',size=[16,16]
    const input=device.createTexture({format,size,usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING})
    const output=device.createTexture({format,size,usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.RENDER_ATTACHMENT})
    const buf=device.createBuffer({size:4096,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ})
    const pass=await createLitPass(device,format)
    device.queue.writeTexture({texture:input},pixels,{bytesPerRow:64},size)
    const encoder=device.createCommandEncoder()
    pass.draw(encoder,input.createView(),output.createView(),data,timer.begin())
    timer.resolve(encoder)
    encoder.copyTextureToBuffer({texture:output},{buffer:buf,bytesPerRow:256},size)
    device.queue.submit([encoder.finish()])
    const err=await device.popErrorScope()
    if(err)throw Error(err.message)
    await buf.mapAsync(GPUMapMode.READ)
    const raw=new Uint8Array(buf.getMappedRange())
    let delta=0
    for(let y=0;y<16;y++)for(let i=0;i<64;i++)
      delta=Math.max(delta,Math.abs(bytes[(15-y)*64+i]-raw[y*256+i]))
    const at=(x,y)=>Array.from(raw.slice(y*256+x*4,y*256+x*4+4))
    const elapsed=await timer.read()
    timer.dispose()
    const stats={elapsed,timestamps,delta,center:at(4,4),corner:at(15,15)}
    buf.unmap();buf.destroy();pass.dispose();input.destroy();output.destroy();device.destroy()
    return stats
  })
  console.log(result)
  assert.ok(result.timestamps ? Number.isFinite(result.elapsed)&&result.elapsed>=0 : result.elapsed===null)
  assert.ok(result.delta<=1)
  for(const [rgba,expected] of [[result.center,[153,179,204,255]],[result.corner,[26,51,77,255]]])
    expected.forEach((v,i)=>assert.ok(Math.abs(rgba[i]-v)<=1))
}finally{await browser.close()}
