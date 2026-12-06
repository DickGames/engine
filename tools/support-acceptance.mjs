// Generate an isolated game. Each route uses the real character controller.
import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {newProject,buildProject} from './project.mjs'
import {buildingLayout} from './layout.mjs'
import {runRoute} from './route.mjs'

const root=resolve(process.argv[2]),out=resolve(process.argv[3])
await mkdir(out,{recursive:true})
await newProject(root)
const manifest=join(root,'Cargo.toml')
await writeFile(manifest,(await readFile(manifest,'utf8')).replace('default-features = false','default-features = true'))
await writeFile(join(root,'src/logic.rs'),`
use engine_core::{World,Input,Contact,GameLogic};
#[derive(Default)]
pub struct Blank;
impl GameLogic for Blank {
    fn fixed_update(&mut self,w:&mut World,i:Input,_:&[Contact]){
        if w.key("gate").is_some(){
            w.set_position("gate",[2.,1.,(3.-w.tick as f32*0.12).max(0.)]);
        }
        w.move_character("player",[i.x*0.05,-0.015,i.z*0.05]).unwrap();
    }
}
`)
const box=(id,position,scale,body={})=>({id,position,scale,body:{kind:'fixed',...body}})
const actor=box('player',[-1,.708,0],[.36,1.4,.36],{kind:'kinematic',character:{step_height:.22,step_width:.09,max_slope_degrees:40,snap_distance:.24}})
const flat=box('floor',[2,-.15,0],[10,.3,4])
const gate=box('gate',[2,1,3],[.25,2,2],{kind:'kinematic'})
const a=Math.atan(.25)
const ramp={...box('ramp',[2+.15*Math.sin(a),.5-.15*Math.cos(a),0],[Math.hypot(4,1),.3,4]),rotation:[0,0,Math.sin(a/2),Math.cos(a/2)]}
const low=box('low',[-1,-.15,0],[2,.3,4])
const high=box('high',[5, .85,0],[2,.3,4])
const plan=buildingLayout({start:'low/start',radius:.18,height:1.4,maxRise:.22,minTread:.09,maxGrade:.5,
  floors:[{id:'low',y:0,bounds:[-2,-2,.5,2],points:[{id:'start',at:[-1,0]},{id:'foot',at:[0,0]}]},
    {id:'high',y:1,bounds:[3.5,-2,6,2],points:[{id:'head',at:[4,0]},{id:'end',at:[5,0]}]}],
  links:[{id:'slope',kind:'ramp',from:'low/foot',to:'high/head',width:4,clearance:2}]})
assert.equal(plan.ok,true)
const up=plan.paths.find(p=>p.id==='high/end').path
const straight=[[-1,0,0],[5,0,0]]
for(const [name,objects,paths,reason] of [
  ['gap',[low,box('far',[3.3,-.15,0],[5.4,.3,4]),box('sensor',[.3,-.15,0],[.6,.3,4],{sensor:true})],[straight],'no_floor'],
  ['gate',[flat,gate],[straight],'stalled'],
  ['ramp',[low,ramp,high],[up,[...up].reverse()],undefined]
]){
  await writeFile(join(root,'scene.json'),JSON.stringify({version:1,camera:{eye:[6,5,9],target:[2,1,0]},entities:[actor,...objects]}))
  await buildProject(root)
  const steps=paths.map(path=>({ticks:350,capture:true,walk:{actor:'player',pivotY:.7,radius:.06,vertical:.16,physics:true,requireFloor:true,path}}))
  const report=await runRoute(root,steps,{renderer:'webgl2'})
  const {passed,tick,failure,walks,environment}=report
  console.log(name,passed,tick,failure)
  assert.equal(failure?.reason,reason)
  assert.equal(passed,!reason)
  if(name==='gate')assert.ok(failure.sweeps.hits.some(h=>h.b==='gate'))
  if(name==='gap')assert.ok(Math.abs(failure.feet[1])<.04&&failure.feet[0]>0)
  if(name==='ramp')assert.equal(walks.reduce((n,w)=>n+w.floorChecks,0),tick+2)
  for(const frame of report.frames)await copyFile(join(root,frame.path),join(out,name+'-'+frame.index+'.png'))
  await writeFile(join(out,name+'.json'),JSON.stringify({steps,passed,tick,failure,walks,environment},null,2)+'\n')
}
