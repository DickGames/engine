// Stream compressed, content-addressed binaries directly into a typed array.
// Inline base64 remains available for offline file:// builds.
export async function unpackAsset(source) {
  let stream
  if (typeof source === 'string') {
    const bytes = Uint8Array.from(atob(source), c => c.charCodeAt(0))
    stream = new Blob([bytes]).stream()
  } else {
    const response = await fetch(source.url)
    if (!response.ok || !response.body) throw Error('Asset HTTP ' + response.status + ': ' + source.url)
    stream = response.body
  }
  return new Uint8Array(await new Response(stream.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
}
