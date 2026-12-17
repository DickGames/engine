// Subprocess lookup for repository tests. Rust owns CLI and MCP.
import {existsSync} from 'node:fs'
import {delimiter, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const target = fileURLToPath(new URL('../mauri/target/', import.meta.url))
const exe = process.platform === 'win32' ? 'mauri.exe' : 'mauri'

export function nativeBinary() {
  const override = process.env.MAURI_BIN
  if (override) {
    if (!existsSync(override)) throw Error('MAURI_BIN points to a missing file: ' + override)
    return resolve(override)
  }
  const dirs = [join(target, 'release'), join(target, 'debug'),
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)]
  for (const dir of dirs) {
    const binary = resolve(dir, exe)
    if (existsSync(binary)) return binary
  }
  throw Error('mauri CLI not found. Build with cargo build --locked --manifest-path tools/mauri/Cargo.toml or set MAURI_BIN.')
}
