// Use a fresh disposable copy of the completed reference game with the current SDK.
import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {runRoute} from '../../tools/route.mjs'
import {tour} from './routes.mjs'
const root=resolve(process.argv[2]),out=resolve(process.argv[3])
const cli=fileURLToPath(new URL('../../tools/cli.mjs',import.meta.url))
const invoke=(args,input)=>execFileSync(process.execPath,[cli,...args],{input,encoding:'utf8',maxBuffer:8e6}).trim()
const scene=(op,args)=>JSON.parse(invoke(['scene',root,op,JSON.stringify(args)]))
const read=path=>readFile(join(root,path),'utf8').then(JSON.parse)
const save=(path,data)=>writeFile(join(root,path),JSON.stringify(data),{flag:'wx'})
await mkdir(out,{recursive:true})
const street=await read('scene.json')
street.entities=street.entities.filter(e=>['street','player','coat','head','cap','shoe-l','shoe-r','exhibit'].includes(e.id))
const sign=street.entities.find(e=>e.id==='exhibit')
sign.asset='../assets/sign.glb'
sign.position=[3,1,4]
street.instances=street.instances.filter(i=>i.id==='outdoor')
street.instances[0].source='../prefabs/set.json'
await mkdir(join(root,'scenes'),{recursive:true})
await save('scenes/street.json',street)
await save('districts.json',{version:1,id:'lighthouse',revision:1,start:'cafe',districts:[
 {id:'cafe',scene:'scene.json',bounds:[-10,-12,10,8],entry:[0,.7,4]},
 {id:'street',scene:'scenes/street.json',bounds:[-10,0,10,8],entry:[0,.7,4]}]})
const results={}
const steps=[...tour,{ticks:2,camera:{eye:[0,1.9,-.8],target:[-3,.7,-3],fov:58},capture:true},
 {ticks:3,district:'street',capture:true},{ticks:3,district:'cafe',capture:true}]
async function check(label){
 const build=JSON.parse(invoke(['build',root]).split('\n').at(-1))
 const manifest=await read('dist/districts/manifest.json')
 const report=await runRoute(root,steps,{renderer:'webgl2',trace:false})
 assert.ok(report.passed,JSON.stringify(report.failure))
 const frame=report.frames.find(f=>f.index===tour.length)
 await copyFile(join(root,frame.path),join(out,label+'.png'))
 results[label]={ticks:report.tick,compilation:build.compilation,changes:build.districts.changes,
   districts:manifest.districts.map(({id,content,required})=>({id,content,required}))}
 console.log(label,JSON.stringify(results[label].changes))
}
await check('before')
const {revision}=scene('inspect',{id:'counter'})
const edit=scene('apply',{expectedRevision:revision,operations:[{op:'patch',id:'counter',values:{color:[.85,.19,.06,1]}}]})
try {
 await check('edited')
} finally {
 const req={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'scene_undo',arguments:{checkpoint:edit.checkpoint}}}
 const reply=JSON.parse(invoke(['mcp',root],JSON.stringify(req)+'\n'))
 assert.ok(reply.result && !reply.result.isError,JSON.stringify(reply))
}
await check('restored')
for(const r of [results.edited,results.restored]){
 assert.deepEqual(r.changes.changed,['cafe'])
 assert.deepEqual(r.changes.unchanged,['street'])
 assert.equal(r.compilation.find(x=>x.entry==='scenes/street.json').reused,true)
}
assert.deepEqual(results.before.districts,results.restored.districts)
const frames=await Promise.all(Object.keys(results).map(k=>readFile(join(out,k+'.png'))))
assert.ok(!frames[0].equals(frames[1]))
assert.ok(frames[0].equals(frames[2]))
await writeFile(join(out,'review.json'),JSON.stringify(results,null,2)+'\n')
