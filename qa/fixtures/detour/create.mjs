import {copyFile,readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {newProject} from '../../../tools/project.mjs'

const root=resolve(process.argv[2]),narrow=process.argv.includes('--narrow')
await newProject(root)
const manifest=join(root,'Cargo.toml')
await writeFile(manifest,(await readFile(manifest,'utf8')).replace('default-features = false','default-features = true'))
await copyFile(new URL('logic.rs',import.meta.url),join(root,'src/logic.rs'))
const box=(id,position,scale,kind='fixed',extra={})=>({id,position,scale,body:{kind,...extra}})
const entities=[
  box('floor',[2,-.15,0],[10,.3,4]),
  {...box('gate',[2,1,narrow?0:3],[.25,2,2],'kinematic'),color:[.95,.38,.13,1]},
  {...box('player',[-1,.708,0],[.36,1.4,.36],'kinematic',{character:{step_height:.22,step_width:.09,max_slope_degrees:40,snap_distance:.24}}),color:[.1,.6,.94,1]}
]
if(narrow)for(const z of [-.75,.75])entities.push(box(z<0?'narrow':'wall',[2,.4,z],[10,.8,.1]))
const navigation={origin:[-2.75,0,narrow?-.5:-1.75],cell_size:.25,
  rows:Array.from({length:narrow?5:15},()=>Array(39).fill(0))}
const scene={version:1,camera:{eye:[5,7,8],target:[2,0,0]},navigation,entities}
const status=equals=>({path:['hud','message'],equals})
const steps=[
  {ticks:narrow?45:80,capture:true,checks:[status(narrow?'Unreachable':'Moving'),
    ...(narrow?[{entity:'player',path:['position','0'],min:-1.01,max:-.99}]:[])]},
  {ticks:220,capture:true,checks:[status('Arrived'),
    {entity:'player',path:['position','0'],min:4.99,max:5.01},
    {entity:'player',path:['position','2'],min:-.01,max:.01},
    {path:['hud','values','unsupported'],equals:0},
    {path:['hud','values','sideways'],...(narrow?{max:.52}:{min:1.2})},
    {path:['hud','score'],min:2,max:25}]}
]
for(const [name,value] of Object.entries({scene,route:steps}))await writeFile(join(root,name+'.json'),JSON.stringify(value,null,2))
