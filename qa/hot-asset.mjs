import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
const require=createRequire(new URL('../tools/package.json',import.meta.url))
const sharp=require('sharp')
const {chromium}=require('playwright-core')
import {author2d} from '../tools/author2d.mjs'
import {watchProject2d} from '../tools/watch2d.mjs'

const ASSET='marker'
const REL='sprite.png'
const BLUE='#1144dd'
const RED='#dd4411'
const BLUE_RGB=[0x11,0x44,0xdd]
const RED_RGB=[0xdd,0x44,0x11]

const png=color=>sharp({create:{width:8,height:8,channels:4,background:color}}).png().toBuffer()
const pause=ms=>new Promise(r=>setTimeout(r,ms))

async function waitChange(changes,match,{timeoutMs=3000}={}){
  const start=Date.now()
  for(;;){
    const hit=changes.find(match)
    if(hit)return hit
    if(Date.now()-start>=timeoutMs)throw Error('timed out waiting for asset change')
    await pause(20)
  }
}

const project=await mkdtemp(join(tmpdir(),'engine-hot-asset-'))
let browser,watcher
try{
  await author2d(project,{op:'create'})
  const manifest=join(project,'project.2d.json')
  const doc=JSON.parse(await readFile(manifest,'utf8'))
  doc.assets={[ASSET]:REL}
  await writeFile(manifest,JSON.stringify(doc,null,2)+'\n')
  const scenePath=join(project,'level.scene.json')
  const scene=JSON.parse(await readFile(scenePath,'utf8'))
  scene.prefabs.marker.components.sprite.asset=ASSET
  await writeFile(scenePath,JSON.stringify(scene,null,2)+'\n')
  const assetPath=join(project,REL)
  await writeFile(assetPath,await png(BLUE))

  const changes=[],errors=[]
  watcher=await watchProject2d(project,{
    intervalMs:40,
    onChange:s=>changes.push(s),
    onError:e=>errors.push(e),
  })
  const baseline=await watcher.scan({force:true})
  const baseRev=baseline.revisions.assets[ASSET]
  assert.equal(typeof baseRev,'string')
  assert.ok(baseline.affected.includes('level'))
  changes.length=0

  const cacheSrc=await readFile(new URL('../web/2d/asset-cache.mjs',import.meta.url))
  browser=await chromium.launch({channel:'chrome'})
  const page=await browser.newPage()
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/'||path===''){
      return route.fulfill({contentType:'text/html',body:'<!doctype html><canvas width="8" height="8"></canvas>'})
    }
    if(path==='/asset-cache.mjs'||path==='/asset-cache'){
      return route.fulfill({contentType:'text/javascript',body:cacheSrc})
    }
    if(path==='/'+REL){
      return route.fulfill({
        contentType:'image/png',
        headers:{'Cache-Control':'no-store'},
        body:await readFile(assetPath),
      })
    }
    return route.abort()
  })
  await page.goto('http://127.0.0.1/')

  const first=await page.evaluate(async url=>{
    const {createAssetCache}=await import('/asset-cache.mjs')
    const cache=createAssetCache({
      load:async(key,signal,rev)=>{
        const res=await fetch(key+'?r='+rev,{signal,cache:'no-store'})
        if(!res.ok)throw Error('asset fetch failed')
        return createImageBitmap(await res.blob())
      },
      dispose:(_k,bmp)=>bmp.close?.(),
    })
    const handle=await cache.retain(url)
    const canvas=document.querySelector('canvas')
    const ctx=canvas.getContext('2d')
    ctx.clearRect(0,0,8,8)
    ctx.drawImage(handle.value,0,0)
    const pixel=Array.from(ctx.getImageData(4,4,1,1).data)
    Object.assign(globalThis,{__hot:{cache,handle,url,ctx}})
    return {pixel,revision:handle.revision}
  },'/'+REL)
  assert.deepEqual(first.pixel.slice(0,3),BLUE_RGB)
  assert.equal(first.revision,1)

  changes.length=0
  await writeFile(assetPath,await png(RED))
  const edited=await waitChange(
    changes,
    s=>s.changed.includes(ASSET)
      &&s.affected.includes('level')
      &&s.revisions.assets[ASSET]!==baseRev,
  )
  assert.deepEqual(edited.changed,[ASSET])
  assert.deepEqual(edited.affected,['level'])

  const second=await page.evaluate(async()=>{
    const {cache,url,ctx}=globalThis.__hot
    const next=await cache.reload(url)
    ctx.clearRect(0,0,8,8)
    ctx.drawImage(next.value,0,0)
    return {
      pixel:Array.from(ctx.getImageData(4,4,1,1).data),
      revision:next.revision,
      current:cache.revision(url),
    }
  })
  assert.deepEqual(second.pixel.slice(0,3),RED_RGB)
  assert.equal(second.revision,2)
  assert.equal(second.current,2)

  const goodRev=edited.revisions.assets[ASSET]
  changes.length=0
  await writeFile(assetPath,Buffer.from('not-a-png'))
  const badSnap=await waitChange(
    changes,
    s=>s.changed.includes(ASSET)
      &&s.affected.includes('level')
      &&s.revisions.assets[ASSET]!==goodRev,
  )
  assert.deepEqual(badSnap.changed,[ASSET])
  assert.deepEqual(badSnap.affected,['level'])
  assert.notEqual(badSnap.revisions.assets[ASSET],goodRev)

  const kept=await page.evaluate(async()=>{
    const {cache,url,ctx}=globalThis.__hot
    let failed=false
    try{await cache.reload(url)}catch{failed=true}
    const bmp=cache.get(url)
    ctx.clearRect(0,0,8,8)
    ctx.drawImage(bmp,0,0)
    return {
      failed,
      pixel:Array.from(ctx.getImageData(4,4,1,1).data),
      revision:cache.revision(url),
    }
  })
  assert.equal(kept.failed,true)
  assert.deepEqual(kept.pixel.slice(0,3),RED_RGB)
  assert.equal(kept.revision,2)

  await page.evaluate(()=>{
    const {cache,handle}=globalThis.__hot
    handle.release()
    cache.dispose()
    delete globalThis.__hot
  })
  assert.deepEqual(errors,[])
  console.log('hot asset reload, last-good on bad refresh, release/dispose ok')
}finally{
  watcher?.close()
  await browser?.close()
  await rm(project,{recursive:true,force:true})
}
