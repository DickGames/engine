import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {normalizeInput} from './preview.mjs'
import {sourceRevision} from './revisions.mjs'

// Only the prefixed JSON lines belong to the protocol. A game may print logs.
export async function nativeSession({cargo,manifest,root,env,content},options,visit){
  const {width=960,height=540}=options
  const child=spawn(cargo,['+stable','run','--quiet','--manifest-path',manifest,'--',content,'--route'],
    {cwd:root,env,stdio:['pipe','pipe','pipe']})
  let diagnostic='',backend=null,input=normalizeInput()
  const done=new Promise(resolve=>{
    child.once('error',error=>resolve(error.message))
    child.once('close',(code,signal)=>resolve(code===0?null:'Native host stopped '+(signal??code)))
  })
  child.stderr.on('data',data=>{diagnostic=(diagnostic+data).slice(-8000)})
  child.stdin.on('error',error=>{diagnostic+=error.message})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  async function ask(op,args={}){
    child.stdin.write(JSON.stringify({op,...args})+'\n')
    for(;;){
      const line=await lines.next()
      if(line.done)throw Error('Native route closed during '+op+' '+diagnostic)
      if(!line.value.startsWith('SDK_ROUTE '))continue
      const packet=JSON.parse(line.value.slice(10))
      if(packet.error)throw Object.assign(Error(packet.error),{completed:packet.completed})
      return packet.value
    }
  }
  const session={
    errors:[],
    input:value=>{input=normalizeInput(value)},
    state:async()=>({frame:await ask('state')}),
    step:ticks=>ask('step',{input,ticks}),
    stepActor:actor=>ask('step',{input,ticks:1,actor}),
    characterOnFloor:actor=>ask('floor',{actor}),
    physicsRecording:enabled=>ask('physics',{enabled}),
    actorSweeps:actor=>ask('sweeps',{actor}),
    inspectCamera:camera=>ask('camera',{camera}),
    async capture(){
      backend=await ask('capture',{width,height})
      return readFile(join(content,'route.png'))
    },
    environment:()=>({backend,platform:process.platform,arch:process.arch,width,height,mode:'native-offscreen'})
  }
  let result
  try{
    result=await visit(session)
  }finally{
    child.stdin.end()
    const failure=await done
    if(failure)throw Error(failure+' '+diagnostic)
  }
  return result
}

export async function nativeRoute(root,steps,options,save,inspect){
  if(steps.some(s=>s.district||s.includeUI))throw Error('Native routes currently require one scene and captures without UI')
  if(options.trace===true)throw Error('Native routes do not collect browser traces')
  for(const key of ['width','height']){
    const n=options[key]
    if(n!==undefined&&(!Number.isInteger(n)||n<1||n>4096))throw Error('Invalid viewport')
  }
  const {runNative}=await import('./native.mjs')
  return runNative(root,undefined,async host=>{
    const source=host.source
    const replay=await save('steps.json',JSON.stringify(steps))
    const result=await nativeSession(host,options,async session=>{
      const report=await inspect(session,steps,(i,png)=>save(i+'.png',png))
      return {...report,environment:session.environment()}
    })
    if(source!==await sourceRevision(root))throw Error('Project changed during native route')
    const report={...result,replay,revision:{source},options:{renderer:'native',width:options.width??960,height:options.height??540}}
    return {...report,report:await save('report.json',JSON.stringify(report))}
  })
}
