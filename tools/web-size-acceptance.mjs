// Run with a fresh output directory. Keep the generated game for browser tests.
import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {run} from './files.mjs'
import {buildProject} from './project.mjs'

const out=resolve(process.argv[2])
await mkdir(out)
const root=join(out,'game')
await run(process.execPath,[fileURLToPath(new URL('../qa/fixtures/daylight/create.mjs',import.meta.url)),root,'--reflections'])
const budget=join(root,'web-budget.json')
await writeFile(budget,JSON.stringify({viewer:1150000}))
const {dist,gzipBytes}=await buildProject(root)
const report=join(dist,'web-size.json')
assert.deepEqual(JSON.parse(await readFile(report)).gzipBytes,gzipBytes)
const previous=await stat(dist)
const bytes=await readFile(report)
await writeFile(budget,'{"viewer":1}')
await assert.rejects(buildProject(root),/Web gzip budget exceeded: viewer .*largest game_viewer_bg.wasm/)
assert.equal((await stat(dist)).ino,previous.ino)
assert.deepEqual(await readFile(report),bytes)
await writeFile(budget,JSON.stringify({viewer:1150000}))
console.log(JSON.stringify({gzipBytes,previousExportPreserved:true}))
