import test from 'node:test'
import assert from 'node:assert/strict'
import {summarize} from './summary.mjs'
const checks={build:true,street:true,reuse:true,import:false,conflict:true,enter:true,indoor:true,outdoor:true,climb:true,return:true}
const trial=(id,extra={})=>({id,kind:'independent',revision:'a',rubric:'r',stable:true,checks,
  evidence:{tour:{passed:true}},metrics:{interventions:null,contextTokens:null},totalCalls:null,...extra})
test('exclude calibration, separate revisions, preserve unknowns and count missing reviews',()=>{
  const s=summarize([{report:trial('s',{kind:'scripted'})},{report:trial('a')},
    {report:trial('b',{stable:false})},{report:trial('c',{revision:'b'}),review:{id:'c',accepted:true,notes:'Reviewed in game'}}])
  assert.equal(s.scriptedExcluded,1)
  assert.equal(s.independent.length,2)
  const [a,b]=s.independent
  assert.equal(a.taskFraction,.45)
  assert.equal(a.pendingReviews,2)
  assert.equal(a.technical,1)
  assert.equal(a.completeMetrics,0)
  assert.equal(b.approved,1)
  assert.equal(b.taskFraction,.9)
})
test('reject duplicates, mismatched reviews and missing tasks',()=>{
  const report=trial('a')
  assert.throws(()=>summarize([{report},{report}]),/repeated/)
  assert.throws(()=>summarize([{report,review:{id:'b',accepted:true,notes:'ok'}}]),/matching/)
  assert.throws(()=>summarize([{report:trial('b',{checks:{}})}]),/Incomplete/)
})
