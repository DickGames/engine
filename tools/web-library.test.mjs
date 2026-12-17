import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {gzipSync} from 'node:zlib'
import {declarationFor} from './declarations.mjs'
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

test('types stay off by default; --types stages isolated 2d declarations without clobber',async t=>{
  const plain=await temp(t,'web-lib-types-off-')
  const plainResult=await webLibrary(plain,['2d/commands','frame-pacing'])
  assert.deepEqual(plainResult.files,['2d/commands.mjs','frame-pacing.mjs'])
  assert.deepEqual((await readdir(join(plain,'2d'))).sort(),['commands.mjs'])

  const out=await temp(t,'web-lib-types-')
  const result=await webLibrary(out,['2d/commands','2d/frame','frame-pacing'],{types:true})
  assert.deepEqual(result.files,[
    '2d/commands.mjs','2d/commands.d.mts',
    '2d/frame.mjs','2d/frame.d.mts',
    'frame-pacing.mjs',
  ])
  assert.deepEqual(
    (await readdir(join(out,'2d'))).sort(),
    ['commands.d.mts','commands.mjs','frame.d.mts','frame.mjs'],
  )
  assert.deepEqual((await readdir(out)).sort(),['2d','frame-pacing.mjs'])
  const hand=await readFile(new URL('../web/2d/commands.d.mts',import.meta.url),'utf8')
  assert.equal(await readFile(join(out,'2d/commands.d.mts'),'utf8'),hand)
  assert.equal(await declarationFor('2d/commands'),hand)
  const generated=await readFile(join(out,'2d/frame.d.mts'),'utf8')
  assert.match(generated,/export.*createFrame/)
  assert.equal(await declarationFor('2d/frame'),generated)

  await assert.rejects(webLibrary(out,['2d/frame'],{types:true}),/overwrite/)
  assert.deepEqual(
    (await readdir(join(out,'2d'))).sort(),
    ['commands.d.mts','commands.mjs','frame.d.mts','frame.mjs'],
  )

  const clash=await temp(t,'web-lib-types-clash-')
  await mkdir(join(clash,'2d'))
  await writeFile(join(clash,'2d/board.d.mts'),'stale')
  await assert.rejects(webLibrary(clash,['2d/board'],{types:true}),/overwrite/)
  assert.deepEqual((await readdir(join(clash,'2d'))).sort(),['board.d.mts'])
  assert.equal(await readFile(join(clash,'2d/board.d.mts'),'utf8'),'stale')

  const cli=await temp(t,'web-lib-types-cli-')
  const ok=await run('./web-library.mjs',[cli,'--types','2d/tap'])
  assert.equal(ok.code,0,ok.stderr)
  const report=JSON.parse(ok.stdout)
  assert.deepEqual(report.staged.files,['2d/tap.mjs','2d/tap.d.mts'])
})

test('staged 2d declarations typecheck a TypeScript consumer sample',async t=>{
  const out=await temp(t,'web-lib-ts-')
  await webLibrary(out,['2d/frame','2d/commands'],{types:true})
  const sample=join(out,'consumer.ts')
  await writeFile(sample,`
import {createFrame} from './2d/frame.mjs'
import {createCommands} from './2d/commands.mjs'
const frame=createFrame(4)
const commands=createCommands(4)
frame.sprite(0,0,1,1)
commands.sprite(0,0,1,1)
export {frame,commands}
`)
  const ts=await import('typescript')
  const program=ts.createProgram([sample],{
    module:ts.ModuleKind.NodeNext,
    moduleResolution:ts.ModuleResolutionKind.NodeNext,
    target:ts.ScriptTarget.ESNext,
    strict:true,
    noEmit:true,
    skipLibCheck:true,
  })
  const errors=ts.getPreEmitDiagnostics(program).filter(d=>d.category===ts.DiagnosticCategory.Error)
  assert.equal(
    errors.length,
    0,
    ts.formatDiagnostics(errors,{
      getCanonicalFileName:f=>f,
      getCurrentDirectory:()=>'',
      getNewLine:()=>'\n',
    }),
  )
})
