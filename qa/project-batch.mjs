import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {nativeBinary} from '../tools/fixtures/mauri.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const bin = nativeBinary()
const temp = mkdtempSync(join(tmpdir(), 'project-batch-'))
const levelRel = 'level.scene.json'
const sideRel = 'side.scene.json'
const projectRel = 'project.2d.json'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const SETUP = `export function setup() { return () => {} }\n`

function raw(args) {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {name: 'project_2d', arguments: args},
  }
  return JSON.parse(execFileSync(
    bin,
    ['mcp', temp],
    {
      cwd: repo,
      input: JSON.stringify(request) + '\n',
      encoding: 'utf8',
      timeout: 330000,
      maxBuffer: 32 * 1024 * 1024,
    },
  ))
}

function call(args) {
  const reply = raw(args)
  assert.ok(!reply.result?.isError, reply.result?.content?.[0]?.text)
  return JSON.parse(reply.result.content[0].text)
}

function writePlugin(id, {requires = [], entry = 'setup.mjs'} = {}) {
  const dir = join(temp, 'extensions', id)
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({id, api: 1, requires, entry}, null, 2) + '\n',
  )
  writeFileSync(join(dir, entry), SETUP)
}

try {
  call({op: 'create', id: 'harbor', width: 384, height: 216})

  const project = JSON.parse(readFileSync(join(temp, projectRel), 'utf8'))
  project.scenes.side = sideRel
  writeFileSync(join(temp, projectRel), JSON.stringify(project, null, 2) + '\n')
  writeFileSync(
    join(temp, sideRel),
    JSON.stringify({
      version: 1,
      prefabs: {marker: {width: 16, height: 16, components: {sprite: {}}}},
      nodes: [{id: 'lamp', prefab: 'marker', x: 8, y: 8}],
    }, null, 2) + '\n',
  )

  writePlugin('base')
  writePlugin('extra', {requires: ['base']})

  const enabled = call({op: 'registry', action: 'enable', packages: ['extra']})
  assert.deepEqual(enabled.enabled, ['base', 'extra'])
  assert.deepEqual(call({op: 'registry', action: 'inspect'}).enabled, ['base', 'extra'])
  assert.deepEqual(call({op: 'registry', action: 'disable', packages: ['base']}).enabled, [])

  const levelRev = call({op: 'inspect', scene: 'level', node: 'beacon'}).revision
  const sideRev = call({op: 'inspect', scene: 'side', node: 'lamp'}).revision
  const level0 = readFileSync(join(temp, levelRel))
  const side0 = readFileSync(join(temp, sideRel))
  assert.equal(levelRev, hash(level0))
  assert.equal(sideRev, hash(side0))

  const edited = call({
    op: 'batch',
    edits: [
      {
        scene: levelRel,
        expectedRevision: levelRev,
        changes: [
          {insert: {id: 'buoy', prefab: 'marker', x: 64, y: 48}},
          {node: 'beacon', components: {merge: {hint: {text: 'dock'}}}},
        ],
      },
      {
        scene: sideRel,
        expectedRevision: sideRev,
        changes: [{node: 'lamp', components: {merge: {glow: {radius: 3}}}}],
      },
    ],
  })
  assert.equal(edited.undo.op, 'batch')
  const level1 = readFileSync(join(temp, levelRel))
  const side1 = readFileSync(join(temp, sideRel))
  assert.equal(edited.revisions[levelRel], hash(level1))
  assert.equal(edited.revisions[sideRel], hash(side1))
  assert.ok(!level0.equals(level1))
  assert.ok(!side0.equals(side1))
  const levelDoc = JSON.parse(level1.toString('utf8'))
  assert.ok(levelDoc.nodes.some(n => n.id === 'buoy'))
  assert.equal(levelDoc.nodes.find(n => n.id === 'beacon').components.hint.text, 'dock')
  assert.equal(JSON.parse(side1.toString('utf8')).nodes[0].components.glow.radius, 3)

  const stale = raw({
    op: 'batch',
    edits: [
      {
        scene: levelRel,
        expectedRevision: levelRev,
        changes: [{node: 'beacon', set: {x: 1}}],
      },
      {
        scene: sideRel,
        expectedRevision: sideRev,
        changes: [{node: 'lamp', set: {x: 1}}],
      },
    ],
  })
  assert.equal(stale.result.isError, true)
  assert.match(stale.result.content[0].text, /Revision conflict/)
  assert.ok(level1.equals(readFileSync(join(temp, levelRel))))
  assert.ok(side1.equals(readFileSync(join(temp, sideRel))))

  const undone = call(edited.undo)
  assert.ok(level0.equals(readFileSync(join(temp, levelRel))))
  assert.ok(side0.equals(readFileSync(join(temp, sideRel))))
  assert.equal(undone.revisions[levelRel], hash(level0))
  assert.equal(undone.revisions[sideRel], hash(side0))

  const redone = call(undone.undo)
  assert.ok(level1.equals(readFileSync(join(temp, levelRel))))
  assert.ok(side1.equals(readFileSync(join(temp, sideRel))))
  assert.equal(redone.revisions[levelRel], hash(level1))
  assert.equal(redone.revisions[sideRel], hash(side1))
} finally {
  rmSync(temp, {recursive: true, force: true})
}
