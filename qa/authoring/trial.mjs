import {execFileSync,spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {appendFile,copyFile,mkdir,readFile,realpath,writeFile,stat} from 'node:fs/promises'
import {join,resolve,relative,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {routes,tour} from './routes.mjs'
import {nativeBinary} from '../../tools/fixtures/mauri.mjs'

const [mode,dir,...args]=process.argv.slice(2)
if(!dir)throw Error('Expected start|cli|conflict|grade DIRECTORY')
const sdk=fileURLToPath(new URL('../../',import.meta.url))
const base=resolve(dir),game=join(base,'game'),clone=join(base,'sdk')
const mauriEnv={...process.env,MAURI_SDK:clone}
const bin=()=>nativeBinary()
const file=name=>join(base,name)
const read=async name=>JSON.parse(await readFile(file(name),'utf8'))
const save=(name,value,flag='w')=>writeFile(file(name),JSON.stringify(value,null,2)+'\n',{flag})
const git=(cwd,...argv)=>execFileSync('git',argv,{cwd,encoding:'utf8'}).trim()
const hash=b=>createHash('sha256').update(b).digest('hex')
const log=event=>appendFile(file('events.jsonl'),JSON.stringify({at:new Date().toISOString(),...event})+'\n')
const color=[.97,.62,.19,1]
const digest=async root=>hash(Buffer.concat(await Promise.all(['brief.md','routes.mjs','trial.mjs'].map(n=>readFile(join(root,'qa/authoring',n))))))
if(mode==='start'){
  const kind=args[0]
  if(!['independent','scripted'].includes(kind))throw Error('Specify independent or scripted')
  const revision=git(sdk,'rev-parse','HEAD')
  await mkdir(base)
  git(sdk,'clone','--quiet','--no-hardlinks','--no-checkout',sdk,clone)
  git(clone,'checkout','--quiet','--detach',revision)
  const rubric=await digest(clone)
  if(rubric!==await digest(sdk))throw Error('Commit the rubric before starting')
  execFileSync('cargo',['build','--locked','--release','--manifest-path',join(clone,'tools/mauri/Cargo.toml')],{stdio:'inherit',env:mauriEnv})
  await mkdir(game)
  await mkdir(file('materials'))
  await copyFile(join(clone,'examples/switchpost/assets/surveyor.glb'),file('materials/original.glb'))
  await writeFile(file('materials/sign.glb'),'glTF truncated')
  await copyFile(join(clone,'qa/authoring/brief.md'),file('brief.md'))
  await save('metrics.json',{interventions:null,contextTokens:null,otherCalls:null})
  await writeFile(file('events.jsonl'),'')
  await save('trial.json',{version:1,id:randomUUID(),kind,revision,rubric,started:new Date().toISOString()},'wx')
  console.log(file('brief.md'))
  process.exit(0)
}
const trial=await read('trial.json')
if(await realpath(sdk)!==await realpath(clone)||await digest(clone)!==trial.rubric)
  throw Error('Run the pinned sdk/qa/authoring/trial.mjs in this trial')
if(await stat(file('report.json')).catch(e=>{if(e.code!=='ENOENT')throw e}))throw Error('Trial already graded')
if(mode==='cli'){
  const [command,...rest]=args
  const start=Date.now()
  let argv
  const event={command}
  if(command==='call'){
    const [name,json='{}']=rest
    if(!name)throw Error('call requires TOOL_NAME [JSON]')
    argv=[bin(),'call',name,game,json]
    event.name=name
    let payload
    try{payload=JSON.parse(json)}catch{}
    if(name==='asset_import'&&payload?.path){
      try{
        const src=isAbsolute(payload.path)?payload.path:resolve(game,payload.path)
        event.sourceHash=hash(await readFile(src))
      }catch{}
      if(payload.name)event.importName=payload.name
    }
    if(name==='scene_apply'&&payload){
      event.expected=payload.expectedRevision
      event.dryRun=Boolean(payload.dryRun)
      event.lamp=payload.operations?.some(o=>o.op==='patch'&&o.id==='lamp'&&o.values?.position?.[1]===2.4)&&!payload.dryRun
    }
    if(name==='scene_inspect')event.inspect=true
  }else if(['new-rust','build','native','serve'].includes(command)){
    argv=[bin(),command,game,...rest]
  }else throw Error(`Unknown trial cli command: ${command}`)
  const result=spawnSync(argv[0],argv.slice(1),{encoding:'utf8',maxBuffer:32*1024*1024,env:mauriEnv})
  if(result.error)throw result.error
  event.ms=Date.now()-start
  event.ok=result.status===0
  if(!event.ok)event.conflict=/Revision conflict/i.test(result.stderr)
  await log(event)
  process.stdout.write(result.stdout)
  process.stderr.write(result.stderr)
  process.exit(result.status??1)
}
if(mode==='conflict'){
  const {inspectScene,applyScene}=await import('../../tools/scenes.mjs')
  const {revision}=await inspectScene(game,'scene.json')
  await applyScene(game,{expectedRevision:revision,operations:[{op:'patch',id:'lamp',values:{color}}]})
  await log({challenge:'lamp',revision})
  console.log(JSON.stringify({previousRevision:revision}))
  process.exit(0)
}
if(mode!=='grade')throw Error('Unknown trial command')
const finished=new Date()
const metrics=await read('metrics.json')
for(const k of ['interventions','contextTokens','otherCalls'])
  if(metrics[k]!==null&&(!Number.isSafeInteger(metrics[k])||metrics[k]<0))throw Error('Invalid '+k)
const events=(await readFile(file('events.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse)
const calls=events.filter(e=>e.command).length
const checks={},evidence={}
const test=async(key,fn)=>{
  try{checks[key]=Boolean(await fn())}catch(e){checks[key]=false;evidence[key]=String(e.message).slice(0,500)}
}
const clean=()=>git(clone,'rev-parse','HEAD')===trial.revision&&!git(clone,'status','--porcelain')
const {runRoute}=await import('../../tools/route.mjs')
const {queryScene}=await import('../../tools/scenes.mjs')
const {sourceRevision}=await import('../../tools/revisions.mjs')
const revision=await sourceRevision(game)
let built=false
await test('build',async()=>{
  if(!clean()||!events.some(e=>e.command==='new-rust'&&e.ok))return false
  const manifest=await readFile(join(game,'Cargo.toml'),'utf8')
  if(!manifest.includes(relative(game,join(clone,'crates/core'))))return false
  const out=execFileSync(bin(),['build',game],{encoding:'utf8',env:mauriEnv})
  const report=JSON.parse(out.trim())
  if(!report.revision||!Array.isArray(report.files))return false
  built=true
  return clean()
})
const scene=()=>read('game/scene.json')
const entity=async id=>(await queryScene(game,{expanded:true,id})).entity
await test('street',async()=>{
  const s=await scene()
  const walls=await Promise.all(['street','floor','left','right'].map(entity))
  return walls.every(e=>e.body?.kind==='fixed'&&!e.body.sensor)&&walls[2].position[0]<0&&walls[3].position[0]>0&&
    s.lighting?.points?.some(p=>p.position[2]<0&&p.color[0]>p.color[2]&&p.intensity>0)
})
await test('reuse',async()=>{
  const s=await scene(),[a,b]=['indoor','outdoor'].map(id=>s.instances.find(i=>i.id===id))
  const [x,y]=await Promise.all(['indoor/table','outdoor/table'].map(entity))
  return a.source===b.source&&Boolean(a.overrides?.table?.color||b.overrides?.table?.color)&&
    JSON.stringify(x.color)!==JSON.stringify(y.color)&&!!await entity('indoor/seat')&&!!await entity('outdoor/seat')
})
await test('import',async()=>{
  const bad=hash(await readFile(file('materials/sign.glb'))),good=hash(await readFile(file('materials/original.glb')))
  const failed=events.findIndex(e=>e.command==='call'&&e.name==='asset_import'&&e.importName==='sign'&&!e.ok&&e.sourceHash===bad)
  const receipt=await read('game/.engine-imports/sign.json')
  return failed>=0&&events.slice(failed+1).some(e=>e.command==='call'&&e.name==='asset_import'&&e.importName==='sign'&&e.ok&&e.sourceHash===good)&&
    hash(await readFile(join(game,'sources/sign.glb')))===good&&receipt.source==='sources/sign.glb'&&receipt.sha256===hash(await readFile(join(game,'assets/sign.glb')))&&
    (await entity('exhibit')).asset==='assets/sign.glb'
})
await test('conflict',async()=>{
  const i=events.findIndex(e=>e.challenge==='lamp')
  if(i<0)return false
  const stale=events.findIndex((e,j)=>j>i&&e.name==='scene_apply'&&e.lamp&&e.conflict&&e.expected===events[i].revision)
  const inspect=events.findIndex((e,j)=>j>stale&&e.name==='scene_inspect'&&e.ok)
  const lamp=await entity('lamp')
  return stale>i&&inspect>stale&&events.slice(inspect+1).some(e=>e.name==='scene_apply'&&e.lamp&&e.ok)&&
    lamp.position[1]===2.4&&JSON.stringify(lamp.color)===JSON.stringify(color)
})
for(const [name,steps] of Object.entries(routes))await test(name,async()=>{
  if(!built)return false
  const r=await runRoute(game,steps,{renderer:'webgl2',trace:false})
  evidence[name]={tick:r.tick,report:r.report,failure:r.failure}
  return r.passed&&r.revision.buildStatus==='matching'
})
if(built){
  await save('tour.json',tour)
  try{
    const r=await runRoute(game,tour,{renderer:'webgl2',trace:false})
    evidence.tour={passed:r.passed,report:r.report,failure:r.failure}
    for(const f of r.frames)await copyFile(join(game,f.path),file('view-'+f.index+'.png'))
  }catch(e){evidence.tour={passed:false,error:e.message}}
}
const stable=clean()&&revision===await sourceRevision(game)
const count=Object.values(checks).filter(Boolean).length
const report={...trial,finished:finished.toISOString(),elapsedSeconds:(finished-Date.parse(trial.started))/1000,
  metrics,wrapperCalls:calls,totalCalls:metrics.otherCalls===null?null:calls+metrics.otherCalls,
  gameRevision:revision,stable,checks,count,total:10,technicalPass:stable&&count>=9&&built&&evidence.tour?.passed===true,
  independent:trial.kind==='independent',humanReview:null,evidence}
await save('report.json',report,'wx')
console.log(JSON.stringify(report))