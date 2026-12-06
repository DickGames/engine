// Follow world-space foot positions through ordinary game controls.
// ticks is a ceiling. Never move an entity directly or skip simulation ticks.
const xyz=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite)
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2])
export function validateWalk(w){
  if(!w||typeof w.actor!=='string'||!w.actor||!Number.isFinite(w.pivotY)||
     ![w.radius,w.vertical].every(n=>Number.isFinite(n)&&n>0)||
     (w.requireFloor!==undefined&&typeof w.requireFloor!=='boolean')||
     (w.physics!==undefined&&typeof w.physics!=='boolean')||
     !Array.isArray(w.path)||w.path.length<2||w.path.length>4096||!w.path.every(xyz)||
     Object.keys(w).some(k=>!['actor','pivotY','radius','vertical','path','physics','requireFloor'].includes(k)))
    throw Error('Expected walk {actor,pivotY,radius,vertical,path:[[x,y,z],...]}')
  for(let i=1;i<w.path.length;i++)
    if(!distance(w.path[i-1],w.path[i])&&w.path[i-1][1]!==w.path[i][1])
      throw Error('Walking requires horizontal travel between elevations')
}

export async function walk(session,w,limit,advance){
  if(!w.physics)return follow(session,w,limit,advance)
  await session.physicsRecording(true)
  try{
    const result=await follow(session,w,limit,advance)
    if(result.failure)result.failure.sweeps=await session.actorSweeps(w.actor)
    return result
  }finally{
    await session.physicsRecording(false)
  }
}

async function follow(session,w,limit,advance){
  const {actor,pivotY,radius,vertical,path}=w
  const summary={actor,reached:0,maxVertical:0,maxLateral:0,samples:[]}
  let state=(await session.state()).frame,index=0,best=Infinity,lastProgress=0
  const fail=(reason,detail={})=>({state,summary,failure:{reason,actor,waypoint:index,target:path[index],...detail}})
  for(let tick=0;;tick++){
    const p=state.entities?.find(e=>e.id===actor)?.position
    if(!xyz(p))return fail('missing_position')
    const feet=[p[0],p[1]-pivotY,p[2]]
    if(w.requireFloor){
      const supported=await session.characterOnFloor(actor)
      if(supported!==true)return fail(supported===false?'no_floor':'floor_unavailable',{feet})
      summary.floorChecks=(summary.floorChecks??0)+1
    }
    if(session.errors.length)return fail('browser',{errors:session.errors.slice(0,5),feet})
    const a=path[Math.max(0,index-1)],b=path[index]
    const dx=b[0]-a[0],dz=b[2]-a[2],den=dx*dx+dz*dz
    const t=den?Math.min(1,Math.max(0,((feet[0]-a[0])*dx+(feet[2]-a[2])*dz)/den)):0
    const expected=a.map((v,k)=>v+t*(b[k]-v))
    const lateral=distance(feet,expected),dy=Math.abs(feet[1]-expected[1])
    summary.maxVertical=Math.max(summary.maxVertical,dy)
    summary.maxLateral=Math.max(summary.maxLateral,lateral)
    if(lateral>radius)return fail(index?'off_path':'wrong_start',{feet,expected,lateral})
    if(dy>vertical)return fail('height',{feet,expected,dy})
    while(index<path.length&&distance(feet,path[index])<=radius&&Math.abs(feet[1]-path[index][1])<=vertical){
      summary.samples.push({tick,waypoint:index,feet})
      summary.reached=++index
      best=Infinity
    }
    if(index===path.length)return {state:session.stepActor?(await session.state()).frame:state,summary}
    const target=path[index],remaining=distance(feet,target)
    if(remaining<best-.001){best=remaining;lastProgress=tick}
    if(tick-lastProgress>=60)return fail('stalled',{feet,remaining})
    if(tick===limit)return fail('timeout',{feet,remaining})
    session.input(remaining?{x:(target[0]-feet[0])/remaining,z:(target[2]-feet[2])/remaining}:{})
    state=session.stepActor?await session.stepActor(actor):await session.step(1)
    advance()
  }
}
