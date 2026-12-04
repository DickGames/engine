// This self-contained function can be embedded in the document head before
// the player script loads. Reuse the exact Response: WebKit can issue a second
// request for a same-origin fetch even after a matching HTML preload.
export function preloadAssets(sources, request = fetch) {
  const pending = new Map()
  for (const {url, timeout} of sources) {
    if (pending.has(url)) continue
    const response = request(url, {
      priority: 'high',
      signal: timeout ? AbortSignal.timeout?.(timeout) : undefined
    })
    response.catch(() => {}) // The eventual reader handles the rejection.
    pending.set(url, response)
  }
  return pending
}

// Keep the decompressed response streaming so a Wasm loader can compile
// sections while subsequent bytes are still in flight.
export async function unpackResponse(source, type = 'application/octet-stream', options) {
  let stream
  if (typeof source === 'string') {
    const bytes = Uint8Array.from(atob(source), c => c.charCodeAt(0))
    stream = new Blob([bytes]).stream()
  } else {
    const {preloaded, ...init} = options ?? {}
    const pending = preloaded?.get(source.url)
    preloaded?.delete(source.url)
    const response = await (pending ?? fetch(source.url, init))
    if (!response.ok || !response.body) throw Error('Asset HTTP ' + response.status + ': ' + source.url)
    stream = response.body
  }
  return new Response(stream.pipeThrough(new DecompressionStream('gzip')), {
    headers: {'Content-Type': type}
  })
}

export async function unpackAsset(source, options) {
  return new Uint8Array(await (await unpackResponse(source, undefined, options)).arrayBuffer())
}

// Only wait for the small representation. If it is missing or corrupted,
// fall back to the original. The caller decides when to upgrade a live scene.
export async function initialAsset(full, preview, load = unpackAsset) {
  if (preview) {
    try { return {bytes: await load(preview), preview: true} }
    catch (error) { return {bytes: await load(full), preview: false, previewError: error} }
  }
  return {bytes: await load(full), preview: false}
}

// Start optional I/O independently of the render loop. Concurrent users
// share both download and installation. Release bytes after install, and
// let a subsequent request retry any failure.
export function assetInstaller(load, install) {
  const pending = new Map(), installed = new Set()
  function request(key) {
    if (!pending.has(key)) {
      const entry = {}
      entry.bytes = Promise.resolve().then(() => load(key))
      // A speculative request can fail before anyone awaits it.
      entry.bytes.catch(() => pending.delete(key))
      pending.set(key, entry)
    }
    return pending.get(key)
  }
  return {
    prefetch(key) {
      if (!installed.has(key)) request(key)
    },
    async ensure(key) {
      if (installed.has(key)) return
      const entry = request(key)
      entry.ready ??= entry.bytes.then(bytes => install(key, bytes))
        .then(() => { installed.add(key) })
        .finally(() => { if (pending.get(key) === entry) pending.delete(key) })
      await entry.ready
    }
  }
}

// Bounded retries for optional upgrades. Never tear down the playable
// representation while a replacement is unavailable.
export async function retryAsset(load, delays = [500, 2000, 8000]) {
  for (const delay of delays) {
    try { return await load() }
    catch { await new Promise(resolve => setTimeout(resolve, delay)) }
  }
  return load()
}
