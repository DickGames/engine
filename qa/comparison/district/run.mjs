import {createRequire} from 'node:module'
import {writeFile,mkdir,readFile,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {serveRoots} from '../../http.mjs'
import {entities,cameras} from './scene.mjs'
const {chromium}=createRequire(new URL('../../../tools/package.json',import.meta.url))('playwright-core')
const [sdk,pc,out,godot,unity]=process.argv.slice(2)
await mkdir(out,{recursive:true})
const door=process.env.DOOR==='1'
if(door){
 if(unity)throw Error('Unity door adapter unavailable')
 await mkdir(out+'/model',{recursive:true})
 execFileSync(process.execPath,[import.meta.dirname+'/door.mjs',out+'/model/door.glb'])
 if(godot&&!(await readFile(godot+'/../door.bin')).equals(await readFile(out+'/model/door.glb')))throw Error('Different door fixture')
}
const options={executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']}
const browser=await chromium.launch(options)
const {server,port}=await serveRoots({sdk,pc,...(door?{model:out+'/model'}:{}),...(godot?{godot}:{}),...(unity?{unity}:{}),test:import.meta.dirname})
try{
 const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
 const hardware=gpu.devices.map(d=>d.deviceString)
 if(/swiftshader|llvmpipe/i.test(hardware.join()))throw Error('Hardware required')
 const hashes={}
 if(door)for(const file of ['index.html','grid.gd','door.mjs'])hashes[file]=createHash('sha256').update(await readFile(import.meta.dirname+'/'+file)).digest('hex')
 if(door)hashes.door=createHash('sha256').update(await readFile(out+'/model/door.glb')).digest('hex')
 for(const path of [sdk+'/game_viewer.js',sdk+'/game_viewer_bg.wasm',pc+'/playcanvas.min.mjs',import.meta.dirname+'/scene.mjs'])
   hashes[path.split('/').pop()]=createHash('sha256').update(await readFile(path)).digest('hex')
 const persistent=process.env.DISK_CACHE==='1'
 const report={door,persistent,hardware,chrome:browser.version(),hashes,boxes:entities.length,samples:[]}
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
       page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,200))})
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
       await page.goto('http://127.0.0.1:'+port+(['godot','unity'].includes(name)?'/'+name+'/':'/test/?'+name)+(door?'#door':''))
       await page.waitForFunction(()=>window.ready)
       if(!i&&cache==='cold')await page.screenshot({path:out+'/'+name+'.png'})
       await page.keyboard.press('ArrowUp')
       await page.waitForFunction(()=>window.result)
       const sample=await page.evaluate(()=>({doorTrace:window.doorTrace,backend:window.backend,ready:window.ready,...window.result,
         resources:[...performance.getEntriesByType('navigation'),...performance.getEntriesByType('resource')].map(r=>({
           path:new URL(r.name).pathname,initiator:r.initiatorType,transfer:r.transferSize,encoded:r.encodedBodySize,decoded:r.decodedBodySize
         }))}))
       server.off('request',record)
       if(!door&&sample.doorTrace!==undefined)throw Error('Use the plain Godot export without DOOR')
       if(door&&sample.doorTrace!=='40,76,205,241,')throw Error('Door transitions '+sample.doorTrace)
       sample.requests=requests
       sample.bytes=sample.resources.reduce((s,r)=>s+r.transfer,0)
       if(errors.length||sample.times.length!==cameras.length-1)throw Error(errors.join()||'Incomplete route')
       const intervals=sample.times.map((t,j)=>(sample.times[j+1]??sample.end)-t).sort((a,b)=>a-b)
       const q=p=>intervals[Math.ceil(intervals.length*p)-1]
       const stats={name,cache,p95:q(.95),p99:q(.99),inputToCallback:sample.times[0]-sample.input}
       console.log(stats,sample.ready,sample.bytes)
       if(door&&!i&&cache==='cold'){
         const sharp=createRequire(new URL('../../../tools/package.json',import.meta.url))('sharp')
         const pixels=[]
         for(const t of [0,.5,1]){
           await page.evaluate(t=>window.probeDoor(t),t)
           await page.waitForFunction(()=>!window.probeRequested)
           await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))))
           const image=await page.screenshot({path:out+'/'+name+'-'+t+'.png'})
           pixels.push(await sharp(image).removeAlpha().raw().toBuffer())
         }
         sample.changedPixels=pixels.slice(1).map((image,j)=>{
           let count=0
           for(let k=0;k<image.length;k+=3)
             if(Math.max(...[0,1,2].map(c=>Math.abs(image[k+c]-pixels[j][k+c])))>20)count++
           return count
         })
         if(sample.changedPixels.some(n=>n<1000))throw Error(name+' stationary door '+sample.changedPixels)
       }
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
