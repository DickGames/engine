import {chromium} from 'playwright-core'
import {createServer} from 'node:http'
import {readFileSync as read,writeFileSync as write} from 'node:fs'
import {gzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
import os from 'node:os'

const variants=['js','phaser','rust','phaser43']
const seconds=Number(process.env.SECONDS_PER_MODE||3)
const samples=Number(process.env.RUNS||5)
const html=new Map(variants.map(v=>['/'+v,gzipSync(read('dist/'+v+'/index.html'),{level:6})]))
const server=createServer((req,res)=>{
  const body=html.get(req.url)
  if(!body)return res.writeHead(404).end()
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Encoding':'gzip',
    'Cache-Control':'public,max-age=3600','Content-Length':body.length}).end(body)
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const url='http://127.0.0.1:'+server.address().port+'/'
const browser=await chromium.launch({channel:'chrome',headless:true})
const sizes=JSON.parse(read('dist/sizes.json'))
const report={chrome:browser.version(),cpu:os.cpus()[0].model,os:os.version(),seconds,samples,sizes,starts:[],runs:[]}
const save=()=>write('dist/measurements.json',JSON.stringify(report))
const order=r=>variants.map((_,i)=>variants[(r+i)%4])
const fresh=()=>browser.newPage({viewport:{width:1100,height:827},deviceScaleFactor:1})
async function startup(v){
  const p=await fresh()
  await p.addInitScript(()=>{
    // First observed frame callback after the app has drawn an input change.
    window.started=new Promise(resolve=>{
      function ready(){
        if(!window.tide?.ready)return requestAnimationFrame(ready)
        const t=performance.now(),canvas=document.querySelector('canvas')
        const r=canvas.getBoundingClientRect()
        canvas.dispatchEvent(new PointerEvent('pointerdown',{clientX:r.x+r.width/2,clientY:r.y+r.height*123/640}))
        requestAnimationFrame(()=>resolve({ready:t,response:performance.now(),goal:tide.goal,draws:tide.draws,
          transferred:performance.getEntriesByType('navigation')[0].transferSize}))
      }
      requestAnimationFrame(ready)
    })
  })
  const times=[]
  for(let i=0;i<2;i++){
    await p.goto(url+v)
    await p.waitForFunction(()=>window.tide?.ready,null,{timeout:10000})
    const t=await p.evaluate(()=>window.started)
    assert.equal(t.goal,0)
    assert(t.draws>=2)
    times.push(t)
    await p.goto('about:blank')
  }
  await p.close()
  return {v,cold:times[0],warm:times[1]}
}
async function run(v,round){
  const p=await fresh()
  await p.goto(url+v)
  await p.waitForFunction(()=>window.tide?.ready)
  const result=await p.evaluate(async({seconds,round})=>{
    const next=()=>new Promise(requestAnimationFrame)
    const runs=[]
    tide.stop()
    for(const m of [0,3,1,2]){
      // Start with the smallest scene so hidden pool entries from the load
      // test cannot inflate the earlier timings.
      const start=await next()
      let t=start,n=0
      while(t-start<1250){tide.frame(n++,m);t=await next()}
      let last=t
      const intervals=[],costs=[]
      n=0
      do{
        const a=performance.now()
        tide.frame(n++,m)
        costs.push(Math.round((performance.now()-a)*1000))
        const now=await next()
        intervals.push(Math.round((now-last)*1000))
        last=now
      }while(last-t<seconds*1000)
      runs.push({m,intervals,costs})
    }
    tide.routes(2000)
    const ts=performance.now()
    const checksum=tide.routes(10000)
    return {round,runs,routeMs:performance.now()-ts,checksum}
  },{seconds,round})
  await p.close()
  return {v,...result}
}
try{
  for(let i=0;i<10;i++)for(const v of order(i)){
    report.starts.push(await startup(v))
  }
  save()
  console.log('Startup complete')
  for(let i=0;i<samples;i++)for(const v of order(i)){
    const result=await run(v,i)
    assert.equal(result.checksum,report.runs[0]?.checksum??result.checksum)
    report.runs.push(result)
    save()
    console.log(i,v,result.routeMs,result.runs.map(x=>x.costs.length))
  }
}finally{
  await browser.close()
  server.close()
}
