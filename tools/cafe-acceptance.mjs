import assert from "node:assert/strict";
import {mkdir,readFile,writeFile,mkdtemp,copyFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {newProject,buildProject} from "./project.mjs";
import {applyBatch} from "./scene-batch.mjs";
import {inspectScene,queryScene,applyScene} from "./scenes.mjs";
import {runRoute} from "./route.mjs";

const root=await mkdtemp(join(tmpdir(),"engine-cafe-"));
console.log(root);
await newProject(root);
const manifest=join(root,"Cargo.toml");
await writeFile(manifest,(await readFile(manifest,"utf8")).replace("default-features = false",'features = ["physics"]'));
const save=(p,v)=>writeFile(join(root,p),JSON.stringify(v,null,2));
await mkdir(join(root,"prefabs"),{recursive:true});
await writeFile(join(root,"src/logic.rs"),`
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
const edit=async(path,operations)=>({path,expectedRevision:(await inspectScene(root,path)).revision,operations});
await applyBatch(root,{edits:[
 await edit(prefab,[{op:"patch",id:"table",values:{scale:[1.5,.12,1]}}]),
 await edit(path,[{op:"repeat",id:"west",ids:["east"],step:[8,0,0]},
 {op:"override",id:"east",entity:"table",values:{color:[.2,.3,.94,1]}}])
]});
const steps=[{ticks:150,checks:[{entity:"player",path:["position","2"],max:-1}]}];
async function run(name){
 await buildProject(root);
 const result=await runRoute(root,steps,{renderer:"webgl2",width:960,height:540});
 await copyFile(join(root,result.frames[0].path),join(root,name+".png"));
 console.log(name,result.failure??result.passed);
 return result;
}
const entity=async id=>(await queryScene(root,{expanded:true,id})).entity;
const east=async()=>Promise.all(["chair","back","table"].map(id=>entity("east/"+id)));
const original=await east();
assert.equal(original[2].scale[0],1.5);
assert.notDeepEqual(original[2].color,(await entity("west/table")).color);
const before=await run("blocked");
assert.ok(before.failure?.actual>0 && before.failure.actual<1);
const area={min:[-.31,.18,-2],max:[.31,.78,3]};
const obstacles=async()=>(await queryScene(root,{expanded:true,area})).matches.filter(e=>e.id!=="player");
const hits=await obstacles();
assert.deepEqual(hits.map(e=>e.id).sort(),["west/back","west/chair"]);
const plan=await queryScene(root,{expanded:true,placement:{
 ids:hits.map(e=>e.id),floor:"floor",reserved:[area]
}});
assert.ok(plan.found);
const operations=[];
for(const hit of hits){
 const {entity}=await queryScene(root,{expanded:true,id:hit.id});
 const [x,y,z]=entity.position;
 operations.push({op:"override",id:"west",entity:hit.id.split("/")[1],values:{position:[x+plan.offset[0],y,z+plan.offset[2]]}});
}
await applyScene(root,await edit(path,operations));
assert.deepEqual(await obstacles(),[]);
assert.deepEqual(await east(),original);
const after=await run("clear");
assert.equal(after.passed,true);
await save("acceptance.json",{steps,before,area,hits,plan,operations,after});
