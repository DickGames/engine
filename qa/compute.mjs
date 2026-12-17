import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {stepParticles} from '../web/2d/particle-step.mjs'
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
try{
  const page=await browser.newPage()
  const errors=[]
  page.on('console',e=>{if(e.type()==='error')errors.push(e.text())})
  const src=await readFile(new URL('../web/2d/compute.mjs',import.meta.url))
  await page.route('http://localhost/**',r=>r.request().url().endsWith('.mjs')
    ?r.fulfill({body:src,contentType:'text/javascript'})
    :r.fulfill({body:'<!doctype html><canvas width=256 height=256></canvas>',contentType:'text/html'}))
  await page.goto('http://localhost/')
  const data=Float32Array.from({length:257*4},(_,i)=>i%4<2?(i%64)/64:((i%32)-16)/32)
  const actual=await page.evaluate(async input=>{
    const {createParticlesGPU}=await import('/compute.mjs')
    const p=await createParticlesGPU(document.querySelector('canvas'),new Float32Array(input))
    try {
      p.step(.5)
      const result=Array.from(await p.read())
      p.destroyDevice()
      for(let i=0;i<50&&!p.lost;i++)await new Promise(ok=>setTimeout(ok,10))
      if(!p.lost)throw Error('Did not report loss')
      await p.restore()
      if(p.lost)throw Error('Recovery failed')
      p.step(.5)
      await p.read()
      return result
    } finally {p.dispose()}
  },Array.from(data))
  assert.deepEqual(errors,[])
  assert.deepEqual(actual,Array.from(stepParticles(data,.5)))
  console.log(browser.version(),'257 particles, readback and device recovery OK')
}finally{await browser.close()}
