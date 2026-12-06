// Exercise rejection paths against the recorded images without a GPU.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const recorded=join(import.meta.dirname,'../../results/engine-2026-12-06/district/door')
test('door evidence reproduces the model and rejects stale timing or stationary geometry',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'door-evidence-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 await cp(recorded,dir,{recursive:true})
 const run=(file,arg)=>execFileSync(process.execPath,[join(import.meta.dirname,file),arg],{stdio:'pipe'})
 const model=join(dir,'model/door.glb'),json=join(dir,'runs.json')
 const bytes=await readFile(model)
 run('door.mjs',model)
 assert.deepEqual(await readFile(model),bytes)
 const verify=()=>run('door-report.mjs',dir)
 verify()
 const original=await readFile(json),report=JSON.parse(original)
 report.samples[0].doorTrace='40,76,206,241,'
 await writeFile(json,JSON.stringify(report))
 assert.throws(verify,/AssertionError/)
 await writeFile(json,original)
 await cp(join(dir,'engine-0.png'),join(dir,'engine-0.5.png'))
 assert.throws(verify,/engine passage/)
})
