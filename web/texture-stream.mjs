import {retryAsset} from './compressed-assets.mjs'

// Stream complete rows into a staging texture with bounded JS/Wasm copies.
// Hold the final block until EOF verifies the gzip trailer and exact byte count.
export async function streamRows(body, rowBytes, height, write, {
  budget = 512 * 1024,
  yieldTurn = () => new Promise(resolve => requestAnimationFrame(resolve)),
} = {}) {
  const total = rowBytes * height
  if (![rowBytes, height, total, budget].every(n => Number.isSafeInteger(n) && n > 0))
    throw Error('Invalid texture dimensions or upload budget')
  const block = new Uint8Array(Math.min(total, rowBytes * Math.max(1, Math.floor(budget / rowBytes))))
  const reader = body.getReader()
  let offset = 0, filled = 0
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      if (value.length > total - offset - filled) throw Error('Oversized texture')
      for (let i = 0; i < value.length;) {
        const count = Math.min(value.length - i, block.length - filled)
        block.set(value.subarray(i, i + count), filled)
        i += count
        filled += count
        if (filled === block.length && offset + filled < total) {
          await write(offset, block)
          offset += filled
          filled = 0
          await yieldTurn()
        }
      }
    }
    if (offset + filled !== total) throw Error('Truncated texture')
    await write(offset, block.subarray(0, filled))
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

// Upgrade previews sequentially so only one full-size staging texture is live.
// Completed sources leave the queue immediately, including inline payloads.
// Calling resume again retries only the remaining upgrades.
export function textureUpgrades(entries, {open, write, cancel, onError, delays, upload}) {
  const pending = new Set(entries)
  let running
  async function drain() {
    for (const entry of pending) {
      try {
        await retryAsset(async () => {
          try {
            const body = await open(entry)
            await streamRows(body, entry.rowBytes, entry.height,
              (offset, bytes) => write(entry, offset, bytes), upload)
          } catch (error) {
            await cancel(entry)
            throw error
          }
        }, delays)
        pending.delete(entry)
      } catch (error) {
        onError?.(entry, error)
      }
    }
    return pending.size === 0
  }
  return function resume() {
    running ??= drain().finally(() => { running = undefined })
    return running
  }
}
