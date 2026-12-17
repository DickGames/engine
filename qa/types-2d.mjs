import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp,rm,readdir,appendFile,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
const sharp=createRequire(new URL('../tools/package.json',import.meta.url))('sharp')
import {author2d} from '../tools/author2d.mjs'
import {LIBRARY_MODULES,webLibrary} from '../tools/web-library.mjs'

const project=await mkdtemp(join(tmpdir(),'engine-types-'))
try{
  const names=LIBRARY_MODULES.filter(n=>n.startsWith('2d/'))
  const files=(await readdir('web/2d')).filter(f=>/^[a-z0-9-]+\.mjs$/.test(f))
  assert.deepEqual(names.map(n=>n.slice(3)+'.mjs').sort(),files.sort())
  await author2d(project,{op:'create',language:'ts'})
  const dir=join(project,'library')
  await webLibrary(dir,names,{types:true})
  const {createExtensions}=await import(pathToFileURL(join(dir,'2d/extensions.mjs')))
  const registry=createExtensions(), events=[]
  const plugin={id:'weather',api:1,setup(){events.push('on');return ()=>events.push('off')}}
  assert.throws(()=>registry.install([plugin,{...plugin,id:'wind',api:2}]),/Incompatible/)
  assert.deepEqual(events,[])
  registry.install([plugin])
  registry.remove('weather')
  assert.deepEqual(events,['on','off'])
  await appendFile(join(project,'main.ts'),"\nimport {createExtensions} from './library/2d/extensions.mjs'\ncreateExtensions().dispose()\n")
  const contract=join(project,'contracts.mts')
  await writeFile(contract,`
import {createScene} from './library/2d/scene.mjs'
import {expandScene} from './library/2d/scene-doc.mjs'
import {createInstance} from './library/2d/instance.mjs'
import {captureScene,restoreScene} from './library/2d/scene-state.mjs'
const scene = createScene()
const inst = createInstance(scene,expandScene({version:1,nodes:[{id:'root'}]}))
const restored = restoreScene(captureScene(scene),createScene)
restored.destroy()
inst.dispose()
scene.destroy()
`)
  for(const name of names){
    const declaration=await readFile(join(dir,name+'.d.mts'),'utf8')
    assert.doesNotMatch(declaration,/\bany\b/,name)
  }
  execFileSync(process.execPath,['tools/node_modules/typescript/bin/tsc','--noEmit','--strict','--target','es2022','--module','esnext','--moduleResolution','bundler',join(project,'main.ts'),contract,...names.map(n=>join(dir,n+'.d.mts'))],{stdio:'inherit'})
  const manifest=join(project,'project.2d.json')
  const doc=JSON.parse(await readFile(manifest))
  doc.assets={marker:'sprite.png',omitted:'unused.png'}
  await writeFile(manifest,JSON.stringify(doc))
  const png=await sharp({create:{width:2,height:2,channels:4,background:'#1144dd'}}).png().toBuffer()
  await writeFile(join(project,'sprite.png'),png)
  await writeFile(join(project,'unused.png'),png)
  const source=join(project,'level.scene.json')
  const level=JSON.parse(await readFile(source))
  level.prefabs.marker.components.sprite.asset='marker'
  await writeFile(source,JSON.stringify(level))
  const initial=await author2d(project,{op:'import'})
  assert.deepEqual(initial.index.unused,['omitted'])
  assert.deepEqual((await author2d(project,{op:'import'})).index.changed,[])
  const check=await author2d(project,{op:'snapshot',textureFormat:'webp'})
  assert.ok(check.imports.includes('sprite.png'))
  assert.ok(!check.imports.includes('unused.png'))
  assert.ok((await readFile(join(project,check.files.html),'utf8')).includes('data:image/webp;base64,'))
  const {data,info}=await sharp(join(project,check.files.png)).removeAlpha().raw().toBuffer({resolveWithObject:true})
  let colored=0
  for(let i=0;i<data.length;i+=info.channels)if(data[i]===17&&data[i+1]===68&&data[i+2]===221)colored++
  assert.ok(colored>0,'compressed marker is missing from the scene')
  assert.deepEqual(check.errors,[])
  assert.equal(check.state.objects[0].x,32)
  console.log('TS strict, standalone project with extension, modules',names.length)
} finally {await rm(project,{recursive:true,force:true})}
