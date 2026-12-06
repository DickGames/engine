import assert from "node:assert/strict";
import {writeFile,mkdtemp,copyFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {spawn,execFileSync} from "node:child_process";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";

const root=await mkdtemp(join(tmpdir(),"engine-cafe-"));
console.log(root);
const cli=fileURLToPath(new URL("./cli.mjs",import.meta.url));
execFileSync(process.execPath,[cli,"new",root]);
const child=spawn(process.execPath,[cli,"mcp",root],{stdio:["pipe","pipe","inherit"]});
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
const calls=[];
async function rpc(method,params){
 const id=calls.push(params.name??method);
 child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
 const reply=JSON.parse((await lines.next()).value);
 assert.equal(reply.id,id);
 if(reply.error||reply.result.isError)throw Error(reply.error?.message??reply.result.content[0].text);
 return reply.result;
}
async function call(name,args={}){
 const r=await rpc("tools/call",{name,arguments:args});
 const text=r.content?.[0]?.text;
 try{return JSON.parse(text)}catch{return text}
}
const write=(path,content)=>call("write_file",{path,content});
const save=(path,v)=>write(path,JSON.stringify(v,null,2));
try{
await rpc("initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"cafe",version:"1"}});
child.stdin.write(JSON.stringify({jsonrpc:"2.0",method:"notifications/initialized"})+"\n");
const manifest=await call("read_file",{path:"Cargo.toml"});
await write("Cargo.toml",manifest.replace("default-features = false",'features = ["physics"]'));
await write("src/logic.rs",`
use engine_core::{Contact,GameLogic,Input,World};
#[derive(Default)]
pub struct Blank;
impl GameLogic for Blank {
 fn fixed_update(&mut self,w:&mut World,_:Input,_:&[Contact]){
   w.set_velocity("player",[0.,0.,-2.]);
 }
}
`);
const box=(id,position,scale,color=[.35,.19,.08,1])=>({id,position,scale,color,shape:"box",body:{kind:"fixed"}});
const prefab="prefabs/cafe.json",path="scene.json";
await save(prefab,{version:1,entities:[
 box("table",[1.8,.8,-1],[1,.12,1]),
 box("base",[1.8,.4,-1],[.25,.8,.25]),
 box("left",[-1.8,1,0],[2.4,2,.15]),
 box("right",[1.8,1,0],[2.4,2,.15]),
 box("chair",[0,.32,0],[.76,.64,.76],[.04,.47,.44,1]),
 box("back",[0,.86,.32],[.76,.44,.12],[.04,.47,.44,1])
]});
await save(path,{version:1,gravity:[0,0,0],camera:{eye:[4,11,10],target:[4,0,0],fov:52},
 entities:[box("floor",[4,-.1,0],[16,.2,9],[.65,.59,.48,1]),
 {...box("player",[0,.48,3],[.6,.6,.6],[1,.23,.04,1]),shape:"sphere",body:{kind:"dynamic",lock_rotation:true}}],
 instances:[{id:"west",source:prefab}]});
const edit=async(path,operations)=>({path,expectedRevision:(await call("scene_inspect",{path})).revision,operations});
await call("scene_batch",{edits:[
 await edit(prefab,[{op:"patch",id:"table",values:{scale:[1.5,.12,1]}}]),
 await edit(path,[{op:"repeat",id:"west",ids:["east"],step:[8,0,0]},
 {op:"override",id:"east",entity:"table",values:{color:[.2,.3,.94,1]}}])
]});
const steps=[{ticks:150,checks:[{entity:"player",path:["position","2"],max:-1}]}];
async function run(name){
 await call("game_build");
 const result=await call("game_route",{steps,renderer:"webgl2",width:960,height:540});
 assert.equal(result.options.trace,true);
 assert.ok(result.timing?.path);
 await copyFile(join(root,result.frames[0].path),join(root,name+".png"));
 console.log(name,result.failure??result.passed);
 return result;
}
const entity=async id=>(await call("scene_inspect",{expanded:true,id})).entity;
const east=async()=>Promise.all(["chair","back","table"].map(id=>entity("east/"+id)));
const original=await east();
assert.equal(original[2].scale[0],1.5);
assert.notDeepEqual(original[2].color,(await entity("west/table")).color);
const before=await run("blocked");
assert.ok(before.failure?.actual>0 && before.failure.actual<1);
const route={actor:"player",targets:[[0,.48,-2]],margin:.01};
const obstacles=async()=>(await call("scene_inspect",{expanded:true,route})).matches;
const hits=await obstacles();
assert.deepEqual(hits.map(e=>e.id).sort(),["west/back","west/chair"]);
const plan=await call("scene_inspect",{expanded:true,placement:{
 ids:hits.map(e=>e.id),floor:"floor",route,edit:true,clearRoute:true
}});
assert.ok(plan.found);
const {operations}=plan.edit;
await call("scene_apply",{...plan.edit,dryRun:true});
const applied=await call("scene_apply",plan.edit);
assert.deepEqual(await obstacles(),[]);
assert.deepEqual(await east(),original);
const after=await run("clear");
assert.equal(after.passed,true);
const review=await call("game_compare",{before:before.report,after:after.report,changes:applied.changes});
assert.ok(review.sameSteps&&review.paired===1&&!review.beforePassed&&review.afterPassed);
console.log("Review",join(root,review.path));
await writeFile(join(root,"acceptance.json"),JSON.stringify({review,calls,steps,before,route,hits,plan,operations,after},null,2));
}finally{child.stdin.end()}
