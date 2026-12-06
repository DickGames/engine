// Run against an ENGINE_BROTLI=1 export. Never change the supplied directory.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {chromium} from 'playwright-core'
import {serve} from './project.mjs'

const dist=resolve(process.argv[2]),fixture=resolve(import.meta.dirname,'../qa/comparison/district')
const report=JSON.parse(await readFile(join(dist,'web-size.json')))
const files=report.files.filter(f=>f.group==='viewer')
assert.equal(files.length,2)
const root=await mkdtemp(join(tmpdir(),'viewer-br-'))
const hash=b=>createHash('sha256').update(b).digest('hex')
let server,browser
try{
  for(const dir of ['sdk','test','model'])await mkdir(join(root,dir))
  for(const name of ['index.html','scene.mjs'])await copyFile(join(fixture,name),join(root,'test',name))
  execFileSync(process.execPath,[join(fixture,'door.mjs'),join(root,'model/door.glb')])
  for(const f of files){
    assert.ok(f.br)
    for(const suffix of ['','.br'])await copyFile(join(dist,f.path+suffix),join(root,'sdk',f.path+suffix))
  }
  server=await serve(root)
  browser=await chromium.launch({channel:'chrome'})
  const runs=[]
  for(const compressed of [false,true]){
    if(compressed)await writeFile(join(root,'web-size.json'),JSON.stringify({files:files.map(f=>({...f,path:'sdk/'+f.path}))}))
    const page=await browser.newPage({viewport:{width:960,height:540}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    const responses=files.map(f=>page.waitForResponse(r=>r.url()===server.url+'/sdk/'+f.path))
    await page.goto(server.url+'/test/index.html?engine#door')
    await page.waitForFunction(()=>window.ready)
    const assets=[]
    for(const [i,response] of (await Promise.all(responses)).entries()){
      const f=files[i],headers=response.headers(),body=await response.body()
      assert.equal(headers['content-encoding'],compressed?'br':undefined)
      assert.equal(hash(body),f.br.original)
      assert.equal(+headers['content-length'],compressed?f.br.bytes:f.bytes)
      assets.push({path:f.path,decoded:body.length,encoded:+headers['content-length'],gzip:f.gzip,sha256:hash(body)})
    }
    await page.keyboard.press('ArrowUp')
    await page.waitForFunction(()=>window.result)
    const trace=await page.evaluate(()=>[window.doorTrace,window.result.times.length])
    assert.deepEqual(trace,['40,76,205,241,',280])
    const images=[]
    for(const t of [0,.5,1]){
      await page.evaluate(t=>window.probeDoor(t),t)
      await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))))
      images.push(hash(await page.screenshot()))
    }
    assert.equal(new Set(images).size,3)
    assert.deepEqual(errors,[])
    runs.push({compressed,assets,trace,images})
    await page.close()
  }
  assert.deepEqual(runs[0].images,runs[1].images)
  console.log(JSON.stringify({chrome:browser.version(),gzipBytes:report.gzipBytes,brotliBytes:report.brotliBytes,runs},null,2))
}finally{
  await browser?.close()
  await server?.stop()
  await rm(root,{recursive:true,force:true})
}
