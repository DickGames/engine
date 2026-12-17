import assert from 'node:assert/strict'
import {chromium} from '../tools/node_modules/playwright-core/index.mjs'
import {readFile} from 'node:fs/promises'

const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  await page.route('**/*',async route=>{
    const file=new URL(route.request().url()).pathname.slice(1)
    if(!file)return route.fulfill({contentType:'text/html',body:'<canvas width="64" height="64"></canvas>'})
    if(!['rig','rig-limits','acoustics'].includes(file))return route.abort()
    await route.fulfill({contentType:'text/javascript',body:await readFile('web/2d/'+file+'.mjs')})
  })
  await page.goto('http://127.0.0.1/')
  const result=await page.evaluate(async()=>{
    const {createRig}=await import('/rig')
    const {constrainPose,drawSkin}=await import('/rig-limits')
    const {createAcoustics}=await import('/acoustics')

    const tex=document.createElement('canvas')
    tex.width=tex.height=32
    const t=tex.getContext('2d')
    t.fillStyle='#f00';t.fillRect(0,0,16,32)
    t.fillStyle='#0f0';t.fillRect(16,0,16,32)

    const influences=[
      [{bone:'root',x:0,y:-8,weight:1}],
      [{bone:'root',x:0,y:8,weight:1}],
      [
        {bone:'root',x:32,y:-8,weight:.25},
        {bone:'tip',x:0,y:-8,weight:.75},
      ],
      [
        {bone:'root',x:32,y:8,weight:.25},
        {bone:'tip',x:0,y:8,weight:.75},
      ],
    ]
    const uv=[{x:0,y:0},{x:0,y:1},{x:1,y:0},{x:1,y:1}]
    const triangles=[0,1,2,1,3,2]
    const limits={tip:[-.4,.4]}

    function poseAt(rawAngle){
      const rig=createRig([
        {id:'root',x:16,y:32,angle:0,length:32},
        {id:'tip',parent:'root',x:32,y:0,angle:0,length:16},
      ])
      const pose=constrainPose({tip:{angle:rawAngle}},limits)
      rig.set('tip',{angle:pose.tip.angle})
      const points=rig.skin(influences)
      const attach=rig.attach('tip',8,0)
      const canvas=document.querySelector('canvas')
      const ctx=canvas.getContext('2d')
      ctx.clearRect(0,0,64,64)
      drawSkin(ctx,tex,points,uv,triangles)
      const pixels=Array.from(ctx.getImageData(36,24,16,16).data)
      return {angle:pose.tip.angle,attach,points,pixels}
    }

    const a=poseAt(0)
    const b=poseAt(2)
    const attachDelta=Math.hypot(b.attach.x-a.attach.x,b.attach.y-a.attach.y)
    let pixelDelta=0
    for(let i=0;i<a.pixels.length;i++)pixelDelta+=Math.abs(a.pixels[i]-b.pixels[i])

    async function tailEnergy(x){
      const rate=44100,frames=Math.floor(rate*.35)
      const context=new OfflineAudioContext(2,frames,rate)
      const fx=createAcoustics(context,{
        dry:0,fade:0,filter:false,compressor:false,
        zones:[{x:0,y:0,radius:8,duration:.2,decay:6,wet:1,seed:42}],
      })
      fx.listener(x,0)
      const click=context.createBuffer(1,2,rate)
      click.getChannelData(0)[0]=1
      const src=context.createBufferSource()
      src.buffer=click
      src.connect(fx.input)
      src.start(0)
      const rendered=await context.startRendering()
      fx.dispose()
      const data=rendered.getChannelData(0)
      let e=0
      for(let i=64;i<data.length;i++)e+=data[i]*data[i]
      return e
    }
    const near=await tailEnergy(0)
    const far=await tailEnergy(20)

    return {
      angles:[a.angle,b.angle],
      attach:[a.attach,b.attach],
      attachDelta,
      pixelDelta,
      near,
      far,
      pointsA:a.points,
      pointsB:b.points,
    }
  })

  assert.equal(result.angles[0],0)
  assert.equal(result.angles[1],.4)
  assert.ok(result.attachDelta>1,`attachDelta ${result.attachDelta}`)
  assert.ok(result.pixelDelta>0,`pixelDelta ${result.pixelDelta}`)
  assert.ok(result.near>result.far*10,`near ${result.near} far ${result.far}`)
  assert.ok(result.far<1e-6,`far ${result.far}`)
  console.log(JSON.stringify({
    angles:result.angles,
    attachDelta:result.attachDelta,
    pixelDelta:result.pixelDelta,
    near:result.near,
    far:result.far,
  }))
} finally {await browser.close()}
