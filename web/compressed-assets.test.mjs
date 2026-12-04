import test from 'node:test'
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {unpackAsset} from './compressed-assets.mjs'
test('offline and streamed payloads decode identically',async()=>{
  const input=Uint8Array.from([0,255,3,42]),encoded=gzipSync(input).toString('base64')
  assert.deepEqual(await unpackAsset(encoded),input)
  assert.deepEqual(await unpackAsset({url:'data:application/octet-stream;base64,'+encoded}),input)
  await assert.rejects(unpackAsset('AAAA'))
})
