/**
 * Walk shipped unbundled browser ESM graphs (static imports + literal
 * import('…') only). Prefer TypeScript's parser from tools when installed;
 * otherwise a scoped lexical scan.
 *
 * Lexical limitations (when typescript is unavailable): only string-literal
 * static/export-from and import('literal') forms; ignores computed import(),
 * import.meta, and non-literal URL construction. Comment/string edge cases may
 * false-positive. Generated terminals are listed explicitly and never opened.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const toolsPackage = join(repo, 'tools/package.json')
const toolsRoot = join(repo, 'tools')

/** @returns {typeof import('typescript') | null} */
function loadTypescript() {
  try {
    return createRequire(toolsPackage)('typescript')
  } catch {
    return null
  }
}

const ts = loadTypescript()

/**
 * @param {string} source
 * @param {string} filePath
 * @returns {string[]}
 */
export function extractImportSpecifiers(source, filePath = 'module.mjs') {
  if (ts) {
    const kind = /\.tsx?$/i.test(filePath) ? ts.ScriptKind.TS : ts.ScriptKind.JS
    const sf = ts.createSourceFile(
      filePath,
      source,
      ts.ScriptTarget.Latest,
      true,
      kind,
    )
    const found = []
    const visit = (node) => {
      if (
        ts.isImportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        found.push(node.moduleSpecifier.text)
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        found.push(node.moduleSpecifier.text)
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        found.push(node.arguments[0].text)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    return found
  }

  // Scoped lexical fallback — see file header for limitations.
  const found = []
  const staticRe =
    /(?:^|[;\s{(])(?:import\s+(?:type\s+)?(?:[^'"\n]*?\sfrom\s+)?|export\s+(?:type\s+)?(?:\*\s+as\s+\w+\s+from\s+|[^'"\n]*?\sfrom\s+)|export\s+\*\s+from\s+)['"]([^'"]+)['"]/g
  const sideEffectRe = /(?:^|[;\s{(])import\s*['"]([^'"]+)['"]/g
  const dynamicRe = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const re of [staticRe, sideEffectRe, dynamicRe]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(source))) found.push(m[1])
  }
  return [...new Set(found)]
}

/**
 * @param {string} spec
 * @param {string} fromFile
 * @param {{ toolsRoot?: string }} [opts]
 * @returns {{ ok: true, path?: string } | { ok: false, reason: string }}
 */
export function classifyBrowserSpecifier(spec, fromFile, opts = {}) {
  if (typeof spec !== 'string' || !spec)
    return { ok: false, reason: 'empty import specifier' }
  if (spec.startsWith('node:'))
    return {
      ok: false,
      reason:
        spec === 'node:sqlite'
          ? 'Node SQLite (node:sqlite)'
          : `node builtin (${spec})`,
    }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const abs = resolve(dirname(fromFile), spec)
    const root = opts.toolsRoot ? resolve(opts.toolsRoot) : null
    if (root && (abs === root || abs.startsWith(root + sep)))
      return { ok: false, reason: `tools dependency (${spec})` }
    return { ok: true, path: abs }
  }
  // Absolute URL schemes other than node: are not bare npm; still reject for
  // shipped browser graphs that must stay relative.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(spec))
    return { ok: false, reason: `non-relative scheme (${spec})` }
  if (spec.startsWith('/'))
    return { ok: false, reason: `absolute path import (${spec})` }
  return { ok: false, reason: `bare npm or Node runtime dep (${spec})` }
}

/**
 * @param {string|string[]} entries
 * @param {{
 *   terminals?: Iterable<string>,
 *   toolsRoot?: string,
 *   readFile?: (path: string, enc: string) => Promise<string>,
 * }} [options]
 */
export async function walkBrowserModuleGraph(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : [entries]
  const terminalSet = new Set(
    [...(options.terminals ?? [])].map((p) => resolve(p)),
  )
  const tools = options.toolsRoot ? resolve(options.toolsRoot) : undefined
  const read = options.readFile ?? ((p, enc) => readFile(p, enc))
  const visited = new Set()
  const edges = []
  const violations = []

  async function visit(file) {
    const abs = resolve(file)
    if (visited.has(abs)) return
    visited.add(abs)
    if (terminalSet.has(abs)) return

    let source
    try {
      source = await read(abs, 'utf8')
    } catch (err) {
      violations.push({
        file: abs,
        spec: null,
        reason: `unreadable module (${err?.message || err})`,
      })
      return
    }

    for (const spec of extractImportSpecifiers(source, abs)) {
      const verdict = classifyBrowserSpecifier(spec, abs, { toolsRoot: tools })
      if (!verdict.ok) {
        edges.push({ from: abs, spec })
        violations.push({ file: abs, spec, reason: verdict.reason })
        continue
      }
      if (!verdict.path) {
        edges.push({ from: abs, spec })
        continue
      }
      const terminal = terminalSet.has(verdict.path)
      edges.push({ from: abs, spec, terminal })
      if (terminal) continue
      await visit(verdict.path)
    }
  }

  for (const entry of list) await visit(entry)
  return {
    parser: ts ? 'typescript' : 'lexical',
    files: [...visited],
    edges,
    violations,
  }
}

/**
 * @param {string|string[]} entries
 * @param {Parameters<typeof walkBrowserModuleGraph>[1]} [options]
 */
export async function assertCleanBrowserGraph(entries, options) {
  const result = await walkBrowserModuleGraph(entries, options)
  if (result.violations.length) {
    const lines = result.violations.map((v) => {
      const where = relative(repo, v.file) || v.file
      return v.spec
        ? `${where} imports ${JSON.stringify(v.spec)} — ${v.reason}`
        : `${where} — ${v.reason}`
    })
    throw new Error(
      `Forbidden browser module dependencies:\n${lines.join('\n')}`,
    )
  }
  return result
}

const playerTerminals = [
  join(repo, 'web/game_viewer.js'),
  join(repo, 'web/msgpack/decode.mjs'),
]

const shippedEntries = [
  join(repo, 'web/player.js'),
  join(repo, 'web/spatial-audio.mjs'),
  join(repo, 'web/input-bindings.mjs'),
  join(repo, 'web/2d/commands.mjs'),
  join(repo, 'web/2d/canvas.mjs'),
]

async function tempGraph(t, prefix = 'browser-deps-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('extractImportSpecifiers sees static, export-from, and literal dynamic imports', () => {
  const specs = extractImportSpecifiers(
    `
    import { a } from './a.mjs';
    import './side.mjs';
    export { b } from "./b.mjs";
    export * from './c.mjs';
    const x = import('./dyn.mjs');
    import(gameAddress);
    import(new URL('./skip.mjs', import.meta.url));
  `,
    'sample.mjs',
  )
  assert.deepEqual(specs.sort(), ['./a.mjs', './b.mjs', './c.mjs', './dyn.mjs', './side.mjs'].sort())
  assert.ok(!specs.includes('./skip.mjs'))
})

test('classifyBrowserSpecifier rejects node builtins, sqlite, bare npm, and tools paths', () => {
  const from = join(repo, 'web/player.js')
  assert.match(
    classifyBrowserSpecifier('node:fs', from).reason,
    /node builtin/,
  )
  assert.match(
    classifyBrowserSpecifier('node:sqlite', from).reason,
    /Node SQLite/,
  )
  assert.match(
    classifyBrowserSpecifier('esbuild', from).reason,
    /bare npm/,
  )
  assert.match(
    classifyBrowserSpecifier('@msgpack/msgpack', from).reason,
    /bare npm/,
  )
  const viaTools = classifyBrowserSpecifier('../tools/fixtures/mauri.mjs', from, {
    toolsRoot,
  })
  assert.equal(viaTools.ok, false)
  assert.match(viaTools.reason, /tools/)
  assert.equal(classifyBrowserSpecifier('./input-bindings.mjs', from).ok, true)
})

test('shipped unbundled browser modules have no Node, tools, sqlite, or bare npm deps', async () => {
  const result = await assertCleanBrowserGraph(shippedEntries, {
    terminals: playerTerminals,
    toolsRoot,
  })
  assert.ok(result.files.some((f) => f.endsWith(`${sep}web${sep}player.js`)))
  assert.ok(
    result.files.some((f) => f.endsWith(`${sep}web${sep}2d${sep}mixer.mjs`)),
    'player audio should reach mixer via spatial-audio',
  )
  assert.ok(
    result.files.some((f) => f.endsWith(`${sep}web${sep}2d${sep}commands.mjs`)),
  )
  assert.ok(
    result.files.some((f) => f.endsWith(`${sep}web${sep}2d${sep}canvas.mjs`)),
  )
  // Generated terminals: edge allowed, file never visited/parsed.
  assert.ok(!result.files.includes(playerTerminals[0]))
  assert.ok(!result.files.includes(playerTerminals[1]))
  assert.ok(
    result.edges.some((e) => e.terminal && e.spec === './game_viewer.js'),
  )
  assert.ok(
    result.edges.some((e) => e.terminal && e.spec === './msgpack/decode.mjs'),
  )
})

test('temp graph detects transitive forbidden dep and literal dynamic import', async (t) => {
  const dir = await tempGraph(t)
  await writeFile(
    join(dir, 'a.mjs'),
    `import './b.mjs';\nconst d = import('./dyn.mjs');\n`,
  )
  await writeFile(join(dir, 'b.mjs'), `import 'node:fs';\n`)
  await writeFile(join(dir, 'dyn.mjs'), `import 'lodash';\n`)

  const result = await walkBrowserModuleGraph(join(dir, 'a.mjs'), {
    toolsRoot: join(dir, 'tools'),
  })
  assert.ok(result.violations.some((v) => v.spec === 'node:fs'))
  assert.ok(result.violations.some((v) => v.spec === 'lodash'))
  await assert.rejects(
    () => assertCleanBrowserGraph(join(dir, 'a.mjs')),
    /Forbidden browser module dependencies[\s\S]*node:fs[\s\S]*lodash/,
  )
})

test('temp graph allows browser-safe relative paths and import loops', async (t) => {
  const dir = await tempGraph(t, 'browser-deps-ok-')
  await writeFile(
    join(dir, 'a.mjs'),
    `import './b.mjs';\nexport const a = 1;\n`,
  )
  await writeFile(
    join(dir, 'b.mjs'),
    `import './a.mjs';\nimport './c.mjs';\n`,
  )
  await writeFile(join(dir, 'c.mjs'), `export const c = 1;\n`)
  const result = await assertCleanBrowserGraph(join(dir, 'a.mjs'), {
    toolsRoot: join(dir, 'tools'),
  })
  assert.equal(result.violations.length, 0)
  assert.equal(result.files.length, 3)
})

test('temp graph rejects relative import into tools and missing modules', async (t) => {
  const dir = await tempGraph(t, 'browser-deps-tools-')
  const toolsDir = join(dir, 'tools')
  await mkdir(toolsDir)
  await writeFile(join(toolsDir, 'leak.mjs'), `export const x = 1;\n`)
  await writeFile(join(dir, 'app.mjs'), `import './tools/leak.mjs';\n`)
  await assert.rejects(
    () =>
      assertCleanBrowserGraph(join(dir, 'app.mjs'), { toolsRoot: toolsDir }),
    /tools dependency/,
  )

  await writeFile(join(dir, 'missing.mjs'), `import './nope.mjs';\n`)
  const miss = await walkBrowserModuleGraph(join(dir, 'missing.mjs'))
  assert.ok(miss.violations.some((v) => /unreadable/.test(v.reason)))
})

test('player terminals stay explicit-only and are not opened', async () => {
  const reads = []
  const realRead = readFile
  const result = await walkBrowserModuleGraph(join(repo, 'web/player.js'), {
    terminals: playerTerminals,
    toolsRoot,
    readFile: async (path, enc) => {
      reads.push(path)
      return realRead(path, enc)
    },
  })
  assert.equal(result.violations.length, 0)
  for (const terminal of playerTerminals) {
    assert.ok(!reads.includes(terminal), `must not read ${terminal}`)
  }
})
