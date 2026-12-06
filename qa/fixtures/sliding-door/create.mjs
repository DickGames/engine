import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {newProject} from '../../../tools/project.mjs'
const root=resolve(process.argv[2])
await newProject(root)
const manifest=join(root,'Cargo.toml')
await writeFile(manifest,(await readFile(manifest,'utf8')).replace('default-features = false','features = ["physics"]'))
await copyFile(join(import.meta.dirname,'logic.rs'),join(root,'src/logic.rs'))
await mkdir(join(root,'assets'))
execFileSync(process.execPath,[resolve(import.meta.dirname,'../../comparison/district/door.mjs'),join(root,'assets/door.glb')])
const scene={version:1,gravity:[0,0,0],camera:{eye:[0,2,7],target:[0,1.4,0],fov:45},entities:[
 {id:'panel',shape:'mesh',asset:'assets/door.glb',animator:{initial:'slide',states:{slide:{clip:'Slide',speed:0,looping:false}}}},
 {id:'solid',visible:false,body:{kind:'kinematic',colliders:[
   {shape:'box',size:[2,2.8,.1],position:[0,1.4,0]},
   {shape:'box',size:[.06,.43,.08],position:[-.86,1.26,.09]}]}},
 {id:'visitor',position:[0,1,2],scale:[.5,1.8,.5],color:[.95,.22,.04,1],
  body:{kind:'kinematic',colliders:[{shape:'capsule',radius:.25,height:1.8}]}},
 {id:'floor',position:[0,-.1,0],scale:[12,.2,10],color:[.6,.55,.48,1]}
]}
await writeFile(join(root,'scene.json'),JSON.stringify(scene,null,2)+'\n')
