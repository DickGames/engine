import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {webSize} from './web-size.mjs'
import {sourceRevision} from './revisions.mjs'

test('web code budgets include nested modules, exclude content and reject invalid limits',async t=>{
  const root=await mkdtemp(join(tmpdir(),'web-size-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const stage=join(root,'dist')
  await mkdir(join(stage,'msgpack/sub'),{recursive:true})
  for(const name of ['game_viewer.js','game_viewer_bg.wasm','game.js','game_bg.wasm','index.html','msgpack/sub/a.mjs','scene.json','game.d.ts'])
    await writeFile(join(stage,name),'abc')
  const n=gzipSync('abc').length
  const before=await sourceRevision(root)
  const set=value=>writeFile(join(root,'web-budget.json'),JSON.stringify(value))
  await set({viewer:2*n,total:6*n})
  assert.notEqual(await sourceRevision(root),before)
  assert.deepEqual((await webSize(root,stage)).gzipBytes,{viewer:2*n,game:2*n,player:2*n,total:6*n})
  await set({viewer:0,total:1})
  await assert.rejects(webSize(root,stage),/viewer .*largest game_viewer.*total/)
  for(const value of [null,[],{typo:1},{total:-1},{game:1.5},{player:'2'}]){
    await set(value)
    await assert.rejects(webSize(root,stage),/web-budget/)
  }
})
