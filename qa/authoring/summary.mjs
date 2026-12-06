import {readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {routes} from './routes.mjs'

export function summarize(entries){
  const seen=new Set(),groups=new Map()
  const tasks=['build','street','reuse','import','conflict',...Object.keys(routes)]
  let scripted=0
  for(const {report:r,review} of entries){
    if(!r.id||seen.has(r.id))throw Error('Missing or repeated trial ID')
    seen.add(r.id)
    if(r.kind==='scripted'){scripted++;continue}
    if(r.kind!=='independent'||!r.revision||!r.rubric||tasks.some(k=>typeof r.checks[k]!=='boolean'))
      throw Error('Incomplete trial')
    if(review&&(review.id!==r.id||typeof review.accepted!=='boolean'||!review.notes?.trim()))
      throw Error('Review requires matching trial ID, accepted and notes')
    const key=r.revision+'/'+r.rubric
    if(!groups.has(key))groups.set(key,{revision:r.revision,rubric:r.rubric,trials:0,technical:0,
      reviewed:0,approved:0,completeMetrics:0,passed:Object.fromEntries(tasks.map(k=>[k,0])),runs:[]})
    const g=groups.get(key)
    g.trials++
    const count=tasks.filter(k=>r.stable&&r.checks[k]).length
    const technical=r.stable&&r.checks.build&&count>=9&&r.evidence.tour?.passed===true
    if(technical)g.technical++
    if(review)g.reviewed++
    if(technical&&review?.accepted)g.approved++
    if([r.metrics.interventions,r.metrics.contextTokens,r.totalCalls].every(Number.isSafeInteger))g.completeMetrics++
    for(const k of tasks)if(r.stable&&r.checks[k])g.passed[k]++
    g.runs.push({id:r.id,count,technical,review:review??null,seconds:r.elapsedSeconds,calls:r.totalCalls,...r.metrics})
  }
  for(const g of groups.values()){
    g.taskFraction=Object.values(g.passed).reduce((a,b)=>a+b,0)/(tasks.length*g.trials)
    g.pendingReviews=g.trials-g.reviewed
  }
  return {scriptedExcluded:scripted,independent:[...groups.values()]}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const entries=[]
  for(const dir of process.argv.slice(2)){
    const read=async name=>JSON.parse(await readFile(join(dir,name),'utf8'))
    const review=await read('review.json').catch(e=>{if(e.code!=='ENOENT')throw e;return null})
    entries.push({report:await read('report.json'),review})
  }
  console.log(JSON.stringify(summarize(entries),null,2))
}
