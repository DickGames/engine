// Use an already configured local safaridriver. Save each completed tier
// separately so a locked screen or a tab reload cannot erase earlier data.
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {populations,policies} from "./crowd-runner.mjs";

const [url,out,port="4444",backend="webgl2"]=process.argv.slice(2);
if(!out||!/^https?:$/.test(new URL(url).protocol)||!/^\d+$/.test(port)||!["webgl2","webgpu"].includes(backend))
 throw Error("Pass device-accessible kit URL, new results directory, local driver port and backend");
async function request(path,data,method="POST"){
 const response=await fetch("http://127.0.0.1:"+port+path,{
   method,headers:{"Content-Type":"application/json"},body:JSON.stringify(data),
   signal:AbortSignal.timeout(90000)
 });
 const {value}=await response.json();
 if(!response.ok)throw Error(value?.message||"WebDriver request failed");
 return value;
}
const session=await request("/session",{capabilities:{alwaysMatch:{browserName:"Safari",platformName:"iOS"}}});
const base="/session/"+session.sessionId;
const js=(script,...args)=>request(base+"/execute/sync",{script,args});
try{
 await request(base+"/url",{url});
 if(!await js("return typeof window.readCrowdReport==='function'"))throw Error("Expected the crowd device kit");
 await mkdir(out);
 for(const count of populations)for(const policy of policies)for(const model of ["whole","split"]){
   await js(`
     for(const [id,v] of Object.entries(arguments[0])){
       const el=document.getElementById(id);el.value=v;
       if(el.value!==String(v))throw Error("Unavailable option "+id);
     }
     document.querySelector("form").requestSubmit();
   `,{backend,policy,model,tier:count});
   const deadline=Date.now()+180000;
   while(!await js("return !document.getElementById('save').disabled")){
     if(Date.now()>deadline)throw Error("Tier timed out");
     await sleep(1000);
   }
   const report=JSON.parse(await js("return JSON.stringify(window.readCrowdReport())"));
   if(report.error||report.backend!==backend||report.policy!==policy||report.split!==(model==="split")||
      report.raw.length!==1||report.raw[0].count!==count||report.raw[0].hidden)
     throw Error(report.error||"Incomplete or mismatched device report");
   await writeFile(join(out,[backend,model,count,policy].join("-")+".json"),JSON.stringify(report)+"\n",{flag:"wx"});
   console.log(model,count,policy,report.raw[0].visibility.visible,report.raw[0].interval.p95);
 }
}finally{await request(base,undefined,"DELETE")}
