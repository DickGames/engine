// Serve only the public daylight export. Open the printed URL on the test device.
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {serveRoots} from './http.mjs';
const [dist,out,host]=process.argv.slice(2);
if(!dist||!out||!host)throw Error('Pass daylight dist, report path and LAN host');
const token=randomUUID();
async function measure(){
 const frame=document.querySelector('iframe'),w=frame.contentWindow;
 const raf=()=>new Promise(requestAnimationFrame);
 while(!w.engine){
  if(w.engineError)throw Error(w.engineError);
  if(performance.now()>90000)throw Error('Startup timeout');
  await raf();
 }
 const e=w.engine,readyMs=w.performance.now(),samples=[],transitions=[];
 const canvas=w.document.querySelector('canvas');
 const report={userAgent:navigator.userAgent,backend:e.backend(),readyMs,width:canvas.width,height:canvas.height,
   secureContext:w.isSecureContext,transitions};
 let prev=await raf();
 const tick=async input=>{
  e.step(1/60,input);
  const now=await raf();samples.push(now-prev);prev=now;
 };
 for(let i=0;i<90;i++){await tick({z:-1});if(!i)report.firstStepMs=w.performance.now();}
 await tick({interact:true});
 report.pose=e.state().hud.message;
 if(report.pose!=='Seated at indoor/seat')throw Error('Seat check failed: '+report.pose);
 const memory=()=>Object.values(e.resourceStats().models).reduce((n,a)=>n+a.vertexBytes+a.indexBytes+a.materialTextureBytes,0);
 const pinned=!!w.crypto?.subtle;
 report.mode=pinned?'district':'ordinary scene';
 for(let cycle=0;cycle<10;cycle++){
  const start=performance.now();
  for(const [id,path] of [['terrace',new URL('scenes/terrace.json',w.location.href)],['cafe',new URL('scene.json',w.location.href)]]){
   if(pinned)await e.changeDistrict(id);else await e.changeScene(path.href);
   if(frame.contentDocument.hidden)throw Error("Safari backgrounded during measurement");
   for(let i=0;i<30;i++)await tick({});
  }
  transitions.push({elapsedMs:performance.now()-start,knownModelBytes:memory()});
 }
 samples.sort((a,b)=>a-b);
 const p=q=>samples[Math.ceil(samples.length*q)-1];
 return {...report,frames:samples.length,p50:p(.5),p95:p(.95),p99:p(.99),worst:samples.at(-1),over50:samples.filter(x=>x>50).length};
}
const {server,port}=await serveRoots({[token]:dist},host,async(req,res,url)=>{
 if(url.pathname!=='/'+token+'/test')return false;
 res.setHeader('Cache-Control','no-store');
 if(req.method==='POST'){
  let data='';for await(const chunk of req){data+=chunk;if(data.length>32768)throw Error('Report too large');}
  const report=JSON.parse(data);
  await writeFile(out,JSON.stringify(report,null,2)+'\n',{mode:0o600});
  res.end('OK');console.log(report.error?'FAILED':'Finished');return true;
 }
 res.setHeader('Content-Type','text/html; charset=utf-8');
 res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}iframe{border:0;width:100vw;height:100dvh}output{position:fixed;top:0;left:0;background:white;padding:8px}</style><iframe src="./index.html?renderer=webgl2&paused&profileFrames=1"></iframe><output>Проверка идёт. Оставьте Safari открытым.</output><script>
 (${measure.toString()})().catch(e=>({error:String(e.message)})).then(async report=>{
 const r=await fetch(location.href,{method:'POST',body:JSON.stringify(report)});
 document.querySelector('output').textContent=report.error||(!r.ok?'Ошибка отправки':'Готово. Можно закрыть страницу.');
 }).catch(e=>document.querySelector('output').textContent=e.message);
 </script>`);return true;
});
console.log('http://'+host+':'+port+'/'+token+'/test');
setTimeout(()=>{server.closeAllConnections();server.close()},1800000).unref();
