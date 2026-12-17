import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises'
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

test('library mode measures nested html/js/mjs/wasm without msgpack or viewer files',async t=>{
  const root=await mkdtemp(join(tmpdir(),'web-size-lib-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const stage=join(root,'lib')
  await mkdir(join(stage,'nested'),{recursive:true})
  for(const [name,body] of [['index.html','<html>'],['app.js','js'],['nested/mod.mjs','mjs'],['nested/opt.wasm','wasm'],['skip.json','{}'],['note.css','body{}']])
    await writeFile(join(stage,name),body)
  const sizes=Object.fromEntries(['<html>','js','mjs','wasm'].map(s=>[s,gzipSync(s).length]))
  const total=sizes['<html>']+sizes.js+sizes.mjs+sizes.wasm
  await writeFile(join(root,'web-budget.json'),JSON.stringify({library:total,total}))
  const report=await webSize(root,stage,{mode:'library'})
  assert.equal(report.mode,'library')
  assert.deepEqual(report.gzipBytes,{library:total,total})
  assert.deepEqual(report.files.map(f=>f.path).sort(),['app.js','index.html','nested/mod.mjs','nested/opt.wasm'])
  await writeFile(join(root,'web-budget.json'),JSON.stringify({total:1}))
  await assert.rejects(webSize(root,stage,{mode:'library'}),/total .* > 1/)
  await writeFile(join(root,'web-budget.json'),JSON.stringify({viewer:1}))
  await assert.rejects(webSize(root,stage,{mode:'library'}),/web-budget/)
  await writeFile(join(root,'web-budget.json'),JSON.stringify({total}))
  await symlink(join(stage,'app.js'),join(stage,'link.mjs'))
  await assert.rejects(webSize(root,stage,{mode:'library'}),/Symlinks are unsupported/)
})

test('Brotli preview negotiates GET and HEAD and rejects stale or corrupt sidecars',async t=>{
  const {serve}=await import('./project.mjs')
  const {precompress}=await import('./web-compression.mjs')
  const root=await mkdtemp(join(tmpdir(),'web-br-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const path=join(root,'game.wasm'),source='abc'.repeat(4096)
  await writeFile(path,source)
  const report={files:[{path:'game.wasm',group:'game'}]}
  await precompress(root,report)
  await writeFile(join(root,'web-size.json'),JSON.stringify(report))
  assert.ok(report.brotliBytes.total<source.length)
  await assert.rejects(precompress(root,report),/EEXIST/)
  const site=await serve(root)
  t.after(()=>site.stop())
  const get=(encoding,method='GET')=>fetch(site.url+'/game.wasm',{method,headers:{'Accept-Encoding':encoding}})
  for(const method of ['GET','HEAD']){
    const r=await get('gzip, BR; q=1',method)
    assert.equal(r.headers.get('content-type'),'application/wasm')
    assert.equal(r.headers.get('vary'),'Accept-Encoding')
    assert.equal(r.headers.get('content-encoding'),'br')
    assert.equal(+r.headers.get('content-length'),report.brotliBytes.total)
    assert.equal(await r.text(),method==='HEAD'?'':source)
  }
  for(const header of ['gzip','br;q=0, *;q=1','br;q=0.1, identity;q=1']){
    const r=await get(header)
    assert.equal(r.headers.get('content-encoding'),null)
    assert.equal(await r.text(),source)
  }
  assert.equal((await get('identity;q=0')).status,406)
  await writeFile(path,'changed')
  assert.equal(await (await get('br')).text(),'changed')
  await writeFile(path,source)
  await writeFile(path+'.br',Buffer.alloc(report.brotliBytes.total))
  assert.equal(await (await get('br')).text(),source)
  assert.equal((await get('br, identity;q=0')).status,406)
})

test('compact viewer rejects invalid binaries, changed exports and size regressions',async()=>{
  const {smallerCompatible}=await import('../web/compact-wasm.mjs')
  const empty=Buffer.from([0,97,115,109,1,0,0,0])
  const padded=Buffer.concat([empty,Buffer.from([0,4,3,97,98,99])])
  const memory=Buffer.concat([empty,Buffer.from([5,3,1,0,1,7,5,1,1,109,2,0])])
  assert.equal(smallerCompatible(padded,empty),true)
  assert.equal(smallerCompatible(empty,padded),false)
  assert.equal(smallerCompatible(empty,empty),false)
  assert.throws(()=>smallerCompatible(memory,empty),/Changed WebAssembly/)
  assert.throws(()=>smallerCompatible(empty,Buffer.from('invalid')),WebAssembly.CompileError)
  const repeated=Buffer.concat([empty,Buffer.from([0,101,0]),Buffer.alloc(100)])
  const noisy=Buffer.concat([empty,Buffer.from([0,61,0]),Buffer.from(Array.from({length:60},(_,i)=>i))])
  assert.equal(smallerCompatible(repeated,noisy),false)
})

test('missing optional optimizer leaves the input and no temporary output',async t=>{
  const {compactViewer}=await import('../web/compact-wasm.mjs')
  const {readFile,readdir}=await import('node:fs/promises')
  const root=await mkdtemp(join(tmpdir(),'compact-test-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const input=join(root,'viewer.wasm'),bytes=Buffer.from([0,97,115,109,1,0,0,0])
  await writeFile(input,bytes)
  await assert.rejects(compactViewer(input,{WASM_OPT:join(root,'missing')}),/ENOENT/)
  assert.deepEqual(await readFile(input),bytes)
  assert.deepEqual(await readdir(root),['viewer.wasm'])
})
