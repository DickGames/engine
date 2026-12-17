import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {nativeBinary} from '../tools/fixtures/mauri.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const bin = nativeBinary()
const temp = mkdtempSync(join(tmpdir(), 'project-2d-'))
const sceneRel = 'level.scene.json'
const pngRel = 'captures/snapshot.png'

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
  const report = JSON.parse(reply.result.content[0].text)
  if (args.op === 'snapshot') {
    const image = reply.result.content[1]
    assert.equal(image.mimeType, 'image/png')
    assert.deepEqual(Buffer.from(image.data, 'base64'), readFileSync(join(temp, pngRel)))
  }
  return report
}

try {
  call({op: 'create', id: 'harbor', width: 384, height: 216})

  const seen = call({op: 'inspect', node: 'beacon'})
  assert.equal(typeof seen.revision, 'string')
  assert.equal(seen.nodes[0].x, 32)
  const scene0 = readFileSync(join(temp, sceneRel))

  const snap0 = call({op: 'snapshot'})
  assert.equal(snap0.state.objects[0].x, 32)
  assert.deepEqual(snap0.errors, [])
  assert.equal(snap0.files.png, pngRel)
  const png0 = readFileSync(join(temp, pngRel))

  const preview = call({
    op: 'apply',
    expectedRevision: seen.revision,
    dryRun: true,
    changes: [{node: 'beacon', set: {x: 76}}],
  })
  assert.equal(preview.dryRun, true)
  assert.ok(scene0.equals(readFileSync(join(temp, sceneRel))))
  assert.equal(call({op: 'inspect', node: 'beacon'}).nodes[0].x, 32)

  const edited = call({
    op: 'apply',
    expectedRevision: seen.revision,
    changes: [{node: 'beacon', set: {x: 76}}],
  })
  assert.equal(typeof edited.revision, 'string')
  assert.equal(edited.undo.op, 'undo')

  const snap1 = call({op: 'snapshot'})
  assert.equal(snap1.state.objects[0].x, 76)
  const png1 = readFileSync(join(temp, pngRel))
  assert.ok(!png0.equals(png1))
  assert.notDeepEqual(snap1.state, snap0.state)

  const stale = raw({
    op: 'apply',
    expectedRevision: seen.revision,
    changes: [{node: 'beacon', set: {x: 1}}],
  })
  assert.equal(stale.result.isError, true)
  assert.match(stale.result.content[0].text, /Revision conflict/)

  call(edited.undo)

  const restored = call({op: 'snapshot'})
  assert.deepEqual(restored.state, snap0.state)
  assert.ok(png0.equals(readFileSync(join(temp, pngRel))))
  assert.ok(scene0.equals(readFileSync(join(temp, sceneRel))))
  assert.equal(call({op: 'inspect', node: 'beacon'}).nodes[0].x, 32)
} finally {
  rmSync(temp, {recursive: true, force: true})
}
