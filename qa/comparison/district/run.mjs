import {createRequire} from 'node:module'
import {writeFile,mkdir,readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {serveRoots} from '../../http.mjs'
import {entities,cameras} from './scene.mjs'
const {chromium}=createRequire(new URL('../../../tools/package.json',import.meta.url))('playwright-core')
const [sdk,pc,out,godot,unity]=process.argv.slice(2)
await mkdir(out,{recursive:true})
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']})
const {server,port}=await serveRoots({sdk,pc,...(godot?{godot}:{}),...(unity?{unity}:{}),test:import.meta.dirname})
try{
 const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
 const hardware=gpu.devices.map(d=>d.deviceString)
 if(/swiftshader|llvmpipe/i.test(hardware.join()))throw Error('Hardware required')
 const hashes={}
 for(const path of [sdk+'/game_viewer.js',sdk+'/game_viewer_bg.wasm',pc+'/playcanvas.min.mjs',import.meta.dirname+'/scene.mjs'])
   hashes[path.split('/').pop()]=createHash('sha256').update(await readFile(path)).digest('hex')
 const report={hardware,chrome:browser.version(),hashes,boxes:entities.length,samples:[]}
 const names=process.env.ONLY?[process.env.ONLY]:['engine','pc',...(godot?['godot']:[]),...(unity?['unity']:[])]
 if(godot)for(const ext of ['wasm','pck','js'])hashes['index.'+ext]=createHash('sha256').update(await readFile(godot+'/index.'+ext)).digest('hex')
 for(let i=0;i<Number(process.env.REPEATS||5);i++)for(const name of names.map((_,j)=>names[(i+j)%names.length])){
   const context=await browser.newContext({viewport:{width:960,height:540}})
   for(const cache of ['cold','warm']){
     const page=await context.newPage(),errors=[]
     page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
     await page.goto('http://127.0.0.1:'+port+(['godot','unity'].includes(name)?'/'+name+'/':'/test/?'+name))
     await page.waitForFunction(()=>window.ready)
     if(!i&&cache==='cold')await page.screenshot({path:out+'/'+name+'.png'})
     await page.keyboard.press('ArrowUp')
     await page.waitForFunction(()=>window.result)
     const sample=await page.evaluate(()=>({backend:window.backend,ready:window.ready,...window.result,
       bytes:[...performance.getEntriesByType('navigation'),...performance.getEntriesByType('resource')].reduce((s,r)=>s+r.transferSize,0)}))
     if(errors.length||sample.times.length!==cameras.length-1)throw Error(errors.join()||'Incomplete route')
     const intervals=sample.times.map((t,j)=>(sample.times[j+1]??sample.end)-t).sort((a,b)=>a-b)
     const q=p=>intervals[Math.ceil(intervals.length*p)-1]
     const stats={name,cache,p95:q(.95),p99:q(.99),inputToCallback:sample.times[0]-sample.input}
     console.log(stats,sample.ready,sample.bytes)
     report.samples.push({...stats,...sample})
     await writeFile(out+'/runs.json',JSON.stringify(report))
     await page.close()
   }
   await context.close()
 }
}finally{server.close();await browser.close()}
