import test from 'node:test'
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {unpackAsset, unpackResponse, initialAsset, assetInstaller, retryAsset, preloadAssets} from './compressed-assets.mjs'
test('offline and streamed payloads decode identically',async()=>{
  const input=Uint8Array.from([0,255,3,42]),encoded=gzipSync(input).toString('base64')
  assert.deepEqual(await unpackAsset(encoded),input)
  assert.deepEqual(await unpackAsset({url:'data:application/octet-stream;base64,'+encoded}),input)
  await assert.rejects(unpackAsset('AAAA'))
})


test('compressed Wasm can compile directly from the response', async () => {
  const wasm = Uint8Array.of(0,97,115,109,1,0,0,0)
  const response = await unpackResponse(gzipSync(wasm).toString('base64'), 'application/wasm')
  assert.equal(response.headers.get('content-type'), 'application/wasm')
  await WebAssembly.instantiateStreaming(response)
})

test('launch does not fetch full geometry unless the preview fails or is absent', async () => {
  const calls = []
  const load = async key => {
    calls.push(key)
    if (key === 'bad') throw Error('missing')
    return key
  }
  assert.deepEqual(await initialAsset('full','small',load), {bytes:'small',preview:true})
  assert.deepEqual(calls,['small'])
  const fallback = await initialAsset('full','bad',load)
  assert.equal(fallback.preview,false)
  assert.equal(fallback.previewError.message,'missing')
  assert.equal(fallback.bytes,'full')
  assert.deepEqual(await initialAsset('full',null,load), {bytes:'full',preview:false})
  assert.deepEqual(calls,['small','bad','full','full'])
})

test('preloading, selection and peer demand share installation, failed installs can retry', async () => {
  const loads = [], installs = []
  const assets = assetInstaller(async key => {
    loads.push(key)
    if (loads.length === 1) throw Error('offline')
    return key + '-data'
  }, async (key,bytes) => {
    assert.equal(bytes,key + '-data')
    installs.push(key)
    if (installs.length === 1) throw Error('invalid')
  })
  assets.prefetch('a')
  await assert.rejects(assets.ensure('a'),/offline/)
  assets.prefetch('a')
  await assert.rejects(assets.ensure('a'),/invalid/)
  assets.prefetch('a')
  await Promise.all([assets.ensure('a'),assets.ensure('a'),assets.ensure('b')])
  await assets.ensure('a')
  assert.deepEqual(loads,['a','a','a','b'])
  assert.deepEqual(installs,['a','a','b'])
})

test('background retries recover and are bounded', async () => {
  let calls = 0
  const load = () => { if (++calls < 3) throw Error('offline'); return 42 }
  await assert.rejects(retryAsset(load,[0]),/offline/)
  assert.equal(calls,2)
  calls = 0
  assert.equal(await retryAsset(load,[0,0]),42)
})

test('head preload can run before player code and transfers each response once', async () => {
  const embedded = (0,eval)('('+preloadAssets.toString()+')')
  const source = {url:'unused-network-url'}, calls = []
  const preloaded = embedded([source,source], async (url,options) => {
    calls.push([url,options.priority])
    return new Response(gzipSync('scene'))
  })
  assert.deepEqual(calls,[[source.url,'high']])
  assert.equal(new TextDecoder().decode(await unpackAsset(source,{preloaded})),'scene')
  assert.equal(preloaded.size,0)
})
