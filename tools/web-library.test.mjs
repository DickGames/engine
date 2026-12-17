import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {gzipSync} from 'node:zlib'
import {LIBRARY_MODULES,webLibrary} from './web-library.mjs'
import {webSize} from './web-size.mjs'

async function temp(t,prefix){
  const dir=await mkdtemp(join(tmpdir(),prefix))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

function run(script,args){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fileURLToPath(new URL(script,import.meta.url)),...args],{stdio:['ignore','pipe','pipe']})
    let stdout='',stderr=''
    child.stdout.on('data',c=>stdout+=c)
    child.stderr.on('data',c=>stderr+=c)
    child.on('error',reject)
    child.on('close',code=>resolve({code,stdout,stderr}))
  })
}

test('stages allowlisted modules for real import without unrelated or Rust files',async t=>{
  const out=await temp(t,'web-lib-')
  const result=await webLibrary(out,['frame-pacing','point-route'])
  assert.deepEqual(result.files,['frame-pacing.mjs','point-route.mjs'])
  assert.deepEqual((await readdir(out)).sort(),['frame-pacing.mjs','point-route.mjs'])
  const pacing=await import(pathToFileURL(join(out,'frame-pacing.mjs')).href)
  assert.equal(typeof pacing.createFramePacer,'function')
  const route=await import(pathToFileURL(join(out,'point-route.mjs')).href)
  assert.equal(typeof route.pointRoute,'function')
  assert.ok(LIBRARY_MODULES.every(name=>!name.includes('rust')&&!name.endsWith('.rs')))
  for(const name of await readdir(out))assert.match(name,/\.mjs$/)
})

test('rejects invalid names, paths, symlinks and overwrites',async t=>{
  const out=await temp(t,'web-lib-bad-')
  await assert.rejects(webLibrary(out,['missing-module']),/Unknown library module/)
  await assert.rejects(webLibrary(out,['../frame-pacing']),/Unknown library module/)
  await assert.rejects(webLibrary(out,['frame-pacing.mjs']),/Unknown library module/)
  await assert.rejects(webLibrary(out,['frame-pacing','frame-pacing']),/Duplicate/)
  await assert.rejects(webLibrary('',['frame-pacing']),/output directory/)
  await assert.rejects(webLibrary(null,['frame-pacing']),/output directory/)
  const file=join(out,'not-a-dir')
  await writeFile(file,'x')
  await assert.rejects(webLibrary(file,['frame-pacing']),/output directory/)
  const linked=join(out,'link-out')
  await symlink(out,linked)
  await assert.rejects(webLibrary(linked,['frame-pacing']),/Symlinks are unsupported/)
  await webLibrary(out,['scene-input'])
  await assert.rejects(webLibrary(out,['scene-input']),/overwrite/)
  assert.deepEqual((await readdir(out)).sort(),['link-out','not-a-dir','scene-input.mjs'])
})

test('preflight rejects named collision without partial staging',async t=>{
  const out=await temp(t,'web-lib-partial-')
  await writeFile(join(out,'point-route.mjs'),'stale')
  await assert.rejects(webLibrary(out,['frame-pacing','point-route']),/overwrite/)
  assert.deepEqual((await readdir(out)).sort(),['point-route.mjs'])
  assert.equal(await readFile(join(out,'point-route.mjs'),'utf8'),'stale')
})

test('CLI emits library size report and budget failures reject',async t=>{
  const out=await temp(t,'web-lib-cli-')
  const ok=await run('./web-library.mjs',[out,'adaptive-profile'])
  assert.equal(ok.code,0,ok.stderr)
  const report=JSON.parse(ok.stdout)
  assert.equal(report.mode,'library')
  assert.equal(report.gzipBytes.library,report.gzipBytes.total)
  assert.deepEqual(report.staged.files,['adaptive-profile.mjs'])
  const mod=await import(pathToFileURL(join(out,'adaptive-profile.mjs')).href)
  assert.equal(typeof mod.adaptiveQuality,'function')

  const tight=await temp(t,'web-lib-budget-')
  await webLibrary(tight,['frame-pacing'])
  const n=gzipSync(await readFile(join(tight,'frame-pacing.mjs'))).length
  await writeFile(join(tight,'web-budget.json'),JSON.stringify({total:n-1}))
  await assert.rejects(webSize(tight,tight,{mode:'library'}),/budget exceeded/)
  const failed=await run('./web-size.mjs',['--library',tight,tight])
  assert.notEqual(failed.code,0)
  assert.match(failed.stderr,/budget exceeded/)

  const bad=await run('./web-library.mjs',[out,'not-a-module'])
  assert.notEqual(bad.code,0)
  assert.match(bad.stderr,/Unknown library module/)
})

test('stages nested 2d modules with directory safety and no partial writes',async t=>{
  const out=await temp(t,'web-lib-2d-')
  assert.ok(LIBRARY_MODULES.includes('2d/commands'))
  assert.ok(LIBRARY_MODULES.includes('2d/canvas'))
  assert.ok(LIBRARY_MODULES.includes('2d/board'))
  assert.ok(LIBRARY_MODULES.includes('2d/webgl2'))
  assert.ok(LIBRARY_MODULES.includes('2d/webgpu'))
  await assert.rejects(webLibrary(out,['2d/../frame-pacing']),/Unknown library module/)
  await assert.rejects(webLibrary(out,['2d']),/Unknown library module/)

  const result=await webLibrary(out,['2d/commands','2d/canvas','2d/board'])
  assert.deepEqual(result.files,['2d/commands.mjs','2d/canvas.mjs','2d/board.mjs'])
  assert.deepEqual((await readdir(join(out,'2d'))).sort(),['board.mjs','canvas.mjs','commands.mjs'])
  const commands=await import(pathToFileURL(join(out,'2d/commands.mjs')).href)
  assert.equal(typeof commands.createCommands,'function')
  const canvas=await import(pathToFileURL(join(out,'2d/canvas.mjs')).href)
  assert.equal(typeof canvas.createCanvas,'function')
  const board=await import(pathToFileURL(join(out,'2d/board.mjs')).href)
  assert.equal(typeof board.createBoard,'function')

  await assert.rejects(webLibrary(out,['2d/commands']),/overwrite/)
  const blocked=await temp(t,'web-lib-2d-file-')
  await writeFile(join(blocked,'2d'),'not-a-dir')
  await assert.rejects(
    webLibrary(blocked,['2d/commands']),
    error=>{
      assert.match(error.message,/output directory/)
      assert.notEqual(error.code,'ENOTDIR')
      return true
    },
  )
  assert.deepEqual(await readdir(blocked),['2d'])
  assert.equal(await readFile(join(blocked,'2d'),'utf8'),'not-a-dir')

  const linkedNest=await temp(t,'web-lib-2d-link-')
  await mkdir(join(linkedNest,'real'))
  await symlink(join(linkedNest,'real'),join(linkedNest,'2d'))
  // Nested symlink segment stays rejected after ensureNestedDirs-before-assertAbsent.
  await assert.rejects(webLibrary(linkedNest,['2d/commands']),/Symlinks are unsupported/)

  const partial=await temp(t,'web-lib-2d-partial-')
  await webLibrary(partial,['2d/board'])
  await assert.rejects(webLibrary(partial,['2d/commands','2d/board']),/overwrite/)
  assert.deepEqual((await readdir(join(partial,'2d'))).sort(),['board.mjs'])
})
