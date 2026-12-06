import {createRequire} from 'node:module'
import {writeFile,mkdir,readFile,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {serveRoots} from '../../http.mjs'
import {entities,cameras} from './scene.mjs'
const {chromium}=createRequire(new URL('../../../tools/package.json',import.meta.url))('playwright-core')
const [sdk,pc,out,godot,unity]=process.argv.slice(2)
await mkdir(out,{recursive:true})
const options={executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']}
const browser=await chromium.launch(options)
const {server,port}=await serveRoots({sdk,pc,...(godot?{godot}:{}),...(unity?{unity}:{}),test:import.meta.dirname})
try{
 const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
 const hardware=gpu.devices.map(d=>d.deviceString)
 if(/swiftshader|llvmpipe/i.test(hardware.join()))throw Error('Hardware required')
 const hashes={}
 for(const path of [sdk+'/game_viewer.js',sdk+'/game_viewer_bg.wasm',pc+'/playcanvas.min.mjs',import.meta.dirname+'/scene.mjs'])
   hashes[path.split('/').pop()]=createHash('sha256').update(await readFile(path)).digest('hex')
 const persistent=process.env.DISK_CACHE==='1'
 const report={persistent,hardware,chrome:browser.version(),hashes,boxes:entities.length,samples:[]}
 const names=process.env.ONLY?[process.env.ONLY]:['engine','pc',...(godot?['godot']:[]),...(unity?['unity']:[])]
 if(godot)for(const ext of ['wasm','pck','js'])hashes['index.'+ext]=createHash('sha256').update(await readFile(godot+'/index.'+ext)).digest('hex')
 for(let i=0;i<Number(process.env.REPEATS||5);i++)for(const name of names.map((_,j)=>names[(i+j)%names.length])){
   const profile=persistent?await mkdtemp(join(tmpdir(),'district-profile-')):null
   const viewport={width:960,height:540}
   let context
   try{
     context=profile?await chromium.launchPersistentContext(profile,{...options,viewport}):await browser.newContext({viewport})
     for(const cache of ['cold','warm']){
       const page=await context.newPage(),errors=[]
       page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
       const requests=[]
       const record=(req,res)=>{
         const entry={path:req.url,method:req.method,cacheControl:req.headers['cache-control']??null}
         requests.push(entry)
         // serveRoots sends each complete response in end(body). Headers supplied
         // directly to writeHead are unavailable through getHeader afterwards.
         const end=res.end
         res.end=function(body,...args){
           entry.bodyBytes=body?Buffer.byteLength(body):0
           entry.status=res.statusCode
           return end.call(this,body,...args)
         }
       }
       server.on('request',record)
       await page.goto('http://127.0.0.1:'+port+(['godot','unity'].includes(name)?'/'+name+'/':'/test/?'+name))
       await page.waitForFunction(()=>window.ready)
       if(!i&&cache==='cold')await page.screenshot({path:out+'/'+name+'.png'})
       await page.keyboard.press('ArrowUp')
       await page.waitForFunction(()=>window.result)
       const sample=await page.evaluate(()=>({backend:window.backend,ready:window.ready,...window.result,
         resources:[...performance.getEntriesByType('navigation'),...performance.getEntriesByType('resource')].map(r=>({
           path:new URL(r.name).pathname,initiator:r.initiatorType,transfer:r.transferSize,encoded:r.encodedBodySize,decoded:r.decodedBodySize
         }))}))
       server.off('request',record)
       sample.requests=requests
       sample.bytes=sample.resources.reduce((s,r)=>s+r.transfer,0)
       if(errors.length||sample.times.length!==cameras.length-1)throw Error(errors.join()||'Incomplete route')
       const intervals=sample.times.map((t,j)=>(sample.times[j+1]??sample.end)-t).sort((a,b)=>a-b)
       const q=p=>intervals[Math.ceil(intervals.length*p)-1]
       const stats={name,cache,p95:q(.95),p99:q(.99),inputToCallback:sample.times[0]-sample.input}
       console.log(stats,sample.ready,sample.bytes)
       report.samples.push({...stats,...sample})
       await writeFile(out+'/runs.json',JSON.stringify(report))
       await page.close()
     }
   }finally{
     await context?.close()
     if(profile)await rm(profile,{recursive:true,force:true})
   }
 }
}finally{server.close();await browser.close()}
