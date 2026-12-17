// Narrow TS surface for APIs not exercised by qa/types-2d.mjs:
// createPolygonMovingSupport contact.dropThrough, resources lifetimes,
// optional material variant profile. Strict tsc only — no runtime deps.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('..',import.meta.url))
const tsc=join(root,'tools/node_modules/typescript/bin/tsc')
const modules=['character','resources','material']

const project=await mkdtemp(join(tmpdir(),'engine-2d-public-api-'))
try{
  const lib=join(project,'2d')
  await mkdir(lib)
  for(const name of modules){
    await copyFile(join(root,`web/2d/${name}.mjs`),join(lib,`${name}.mjs`))
    await copyFile(join(root,`web/2d/${name}.d.mts`),join(lib,`${name}.d.mts`))
  }

  const characterDts=await readFile(join(lib,'character.d.mts'),'utf8')
  assert.match(characterDts,/\bdropThrough\?:/)
  assert.match(characterDts,/\bdroppedThrough:/)
  assert.match(characterDts,/\bcreatePolygonMovingSupport\b/)
  const resourcesDts=await readFile(join(lib,'resources.d.mts'),'utf8')
  assert.match(resourcesDts,/\bcreateAssetCache\b/)
  assert.match(resourcesDts,/\brelease\(\): void/)
  const materialDts=await readFile(join(lib,'material.d.mts'),'utf8')
  assert.match(materialDts,/\bimplementations\?:/)
  assert.match(materialDts,/\brefuseUnsupported\?:/)

  const support=join(project,'support.mts')
  await writeFile(support,`import {
  createPolygonMovingSupport,
  type PolygonFootContact,
  type PolygonStepResult,
} from './2d/character.mjs'

const support = createPolygonMovingSupport({
  hull: [[0, 0], [20, 0], [20, 4], [0, 4]],
  contactTol: 1,
})
const state = support.createRiderState(0)
const pose = {x: 0, y: 0, angle: 0}
const contact: PolygonFootContact = {footX: 10, footY: 0, dropThrough: true}
const result: PolygonStepResult = support.step(
  state,
  {prev: pose, next: {x: 2, y: 0, angle: 0}},
  contact,
)
const dropped: boolean = result.droppedThrough
void dropped

// @ts-expect-error dropThrough must be boolean when present
support.step(state, {prev: pose, next: pose}, {footX: 0, footY: 0, dropThrough: 'yes'})
// @ts-expect-error unknown contact flag
support.step(state, {prev: pose, next: pose}, {footX: 0, footY: 0, fallThrough: true})
`)

  const lifetimes=join(project,'lifetimes.mts')
  await writeFile(lifetimes,`import {
  createAssetCache,
  createExternalResource,
  type ExternalResource,
  type ResourceCache,
} from './2d/resources.mjs'

const external: ExternalResource = createExternalResource({bytes: 32})
external.release()
const released: boolean = external.released
void released

const cache: ResourceCache<string, Blob> = createAssetCache({
  load: async (key, _signal, _attempt) => new Blob([key]),
  dispose: (_key, value) => {
    void value
  },
  bytes: (_key, value) => value.size,
  byteLimit: 4096,
})
const scope = cache.scope()
scope.release('unused')
scope.unload()
void cache.stats.resident
cache.dispose()

// @ts-expect-error byteLimit must be number
createAssetCache({load: async () => new Blob(), byteLimit: 'limit'})
// @ts-expect-error unknown cache option
createAssetCache({load: async () => new Blob(), keepForever: true})
`)

  const material=join(project,'material-profile.mts')
  await writeFile(material,`import {
  inspectMaterialCapabilities,
  resolveMaterialVariant,
  type MaterialBackend,
  type MaterialVariant,
} from './2d/material.mjs'

const backend: MaterialBackend = 'webgl2'
// Optional profile: omit unused backend impls and refuseUnsupported.
const variant: MaterialVariant = {
  effect: 'spriteTint',
  implementations: {
    canvas2d: () => 'c2d',
    webgl2: () => 'gl',
  },
  fallback: () => 'plain',
}
const resolved = resolveMaterialVariant(variant, backend)
void resolved.mode
void resolved.reason
void inspectMaterialCapabilities('canvas2d').supported

const strict: MaterialVariant = {
  effect: 'customFragment',
  fallback: () => null,
  refuseUnsupported: true,
}
void resolveMaterialVariant(strict, 'webgpu').run

// @ts-expect-error invalid material backend
resolveMaterialVariant(variant, 'metal')
const badImpl: MaterialVariant = {
  effect: 'spriteDraw',
  // @ts-expect-error implementations must be callables
  implementations: {webgl2: 1},
  fallback: () => null,
}
void badImpl
`)

  const declarations=modules.map(name=>join(lib,`${name}.d.mts`))
  execFileSync(process.execPath,[
    tsc,
    '--noEmit',
    '--strict',
    '--target','es2022',
    '--module','esnext',
    '--moduleResolution','bundler',
    support,
    lifetimes,
    material,
    ...declarations,
  ],{stdio:'inherit',cwd:project})

  console.log('2d public API TS: dropThrough, resource lifetimes, material profile')
} finally {
  await rm(project,{recursive:true,force:true})
}
