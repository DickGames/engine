import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {cpSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {nativeBinary} from '../tools/fixtures/mauri.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const bin = nativeBinary()
const temp = mkdtempSync(join(tmpdir(), 'author-2d-'))
const mapRel = 'examples/breakwater/islands.tilemap.json'
const actions = [{x: 96, y: 480}, {x: 96, y: 352}]
const snap = out => ({
  op: 'snapshot',
  entry: 'examples/breakwater/main.mjs',
  template: 'examples/breakwater/index.html',
  out,
  actions,
})

function call(name, args) {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {name, arguments: args},
  }
  const reply = JSON.parse(execFileSync(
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
  assert.ok(!reply.result?.isError, reply.result?.content?.[0]?.text)
  return JSON.parse(reply.result.content[0].text)
}

try {
  cpSync(join(repo, 'examples/breakwater'), join(temp, 'examples/breakwater'), {recursive: true})
  cpSync(join(repo, "examples/action-host.mjs"), join(temp, "examples/action-host.mjs"))
  cpSync(join(repo, 'web/2d'), join(temp, 'web/2d'), {recursive: true})
  const mapFile = join(temp, mapRel)
  const originalMap = readFileSync(mapFile)

  const first = call('game_2d', snap('captures/mission-mcp'))
  assert.equal(first.state.preview.next.boat, 42)

  const cell = call('tile_map', {
    op: 'inspect',
    path: mapRel,
    layer: 'sea',
    index: 49,
  })
  assert.equal(cell.value, 0)
  assert.equal(typeof cell.revision, 'string')

  const undo = call('tile_map', {
    op: 'edit',
    path: mapRel,
    layer: 'sea',
    index: 49,
    value: 1,
    expectedRevision: cell.revision,
  })
  assert.equal(undo.op, 'undo')

  const blocked = call('game_2d', snap('captures/mission-mcp-blocked'))
  assert.equal(blocked.state.preview, null)

  call('tile_map', undo)

  const restored = call('game_2d', snap('captures/mission-mcp-restored'))
  assert.deepEqual(restored.state, first.state)
  assert.ok(originalMap.equals(readFileSync(mapFile)))
} finally {
  rmSync(temp, {recursive: true, force: true})
}
