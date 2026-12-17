import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import * as esbuild from "esbuild";
import { atomicWrite, exists, inside, projectPath } from "./files.mjs";

const OPS = new Set(["inspect", "build", "run", "snapshot", "action"]);
const MICRO_WEB = new Set([
  "web/2d/tap.mjs",
  "web/2d/commands.mjs",
  "web/2d/canvas.mjs",
  "web/tap.mjs",
  "web/commands.mjs",
  "web/canvas.mjs",
]);
const CANVAS_W = 320;
const CANVAS_H = 180;
const CHROME_ARGS = [
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-extensions",
  "--disable-sync",
  "--metrics-recording-only",
  "--no-first-run",
];

const toPosix = (p) => (sep === "/" ? p : p.split(sep).join("/"));

function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    const req = createRequire(join(process.env.PLAYWRIGHT_PATH, "package.json"));
    try {
      return req(".");
    } catch {
      return req("playwright-core");
    }
  }
  return createRequire(new URL("./package.json", import.meta.url))("playwright-core");
}

function validateActions(actions) {
  if (!Array.isArray(actions)) throw Error("Expected actions array");
  return actions.map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw Error(`Invalid action at ${i}: expected {x, y} or {restart: true}`);
    const keys = Object.keys(item);
    if (item.restart === true && keys.length === 1) return { restart: true };
    if (
      keys.length === 2 &&
      "x" in item &&
      "y" in item &&
      Number.isFinite(item.x) &&
      Number.isFinite(item.y)
    ) {
      return { x: item.x, y: item.y };
    }
    throw Error(`Invalid action at ${i}: expected {x, y} or {restart: true}`);
  });
}

function isMicroAllowed(rootReal, entryDir, fileAbs) {
  const rel = toPosix(relative(rootReal, fileAbs));
  if (rel.startsWith("web/")) return MICRO_WEB.has(rel);
  if (entryDir !== rootReal && inside(entryDir, fileAbs)) return true;
  if (entryDir === rootReal && !rel.includes("/")) return true;
  return false;
}

function measure(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  return {
    raw: buf.length,
    gzip: gzipSync(buf, { level: 6 }).length,
    brotli: brotliCompressSync(buf, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  };
}

function buildHtml(js,project) {
  const w=project?.width??CANVAS_W,h=project?.height??CANVAS_H;
  const safeJs = js.replace(/<\/script/gi, "<\\/script");
  return (
    `<!doctype html>\n` +
    `<html lang="en">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n` +
    `<link rel="icon" href="data:,">\n` +
    `<title>${(project?.title??'2D').replaceAll('&','&amp;').replaceAll('<','&lt;')}</title>\n` +
    `<style>html,body{margin:0;width:100%;height:100%;background:#0b132b;overflow:hidden;display:grid;place-items:center}` +
    `#game{display:block;width:min(100vw,calc(100vh*${w}/${h}));height:auto;max-width:100vw;max-height:100vh;aspect-ratio:${w}/${h};background:#0b132b;image-rendering:pixelated;touch-action:none}</style>\n` +
    `</head>\n` +
    `<body>\n` +
    `<canvas id="game" width="${w}" height="${h}"></canvas>\n` +
    `<script type="module">${safeJs}</script>\n` +
    `</body>\n` +
    `</html>\n`
  );
}

async function bundleEntry(rootReal, entryRel, entryAbs, micro, template, project) {
  const entryDir = dirname(entryAbs);
  if (micro && !isMicroAllowed(rootReal, entryDir, entryAbs))
    throw Error("Micro mode disallows entry: " + entryRel);

  const guardPlugin = {
    name: "two-import-guard",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point" || args.pluginData?.checked) return null;
        if (
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(args.path) ||
          (!args.path.startsWith("./") && !args.path.startsWith("../"))
        ) {
          return {
            errors: [{ text: "External or bare imports are disallowed: " + args.path }],
          };
        }
        const resolved = await build.resolve(args.path, {
          resolveDir: args.resolveDir,
          kind: args.kind,
          importer: args.importer,
          pluginData: { checked: true },
        });
        if (resolved.errors.length) return resolved;
        if (!resolved.path)
          return { errors: [{ text: "Unresolved import: " + args.path }] };
        if (!inside(rootReal, resolved.path))
          return { errors: [{ text: "Import is outside project: " + args.path }] };
        const rel = toPosix(relative(rootReal, resolved.path));
        try {
          await projectPath(rootReal, rel);
        } catch (e) {
          return { errors: [{ text: String(e?.message || e) }] };
        }
        if (micro && !isMicroAllowed(rootReal, entryDir, resolved.path)) {
          return {
            errors: [{ text: "Micro mode disallows import: " + rel }],
          };
        }
        return { path: resolved.path };
      });
    },
  };

  const result = await esbuild.build({
    entryPoints: [entryAbs],
    ...(project ? {banner:{js:'globalThis.mauriProject='+JSON.stringify(project)+';'}} : {}),
    absWorkingDir: rootReal,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    minify: true,
    legalComments: "none",
    logLevel: "silent",
    plugins: [guardPlugin],
  });

  const js = result.outputFiles[0]?.text ?? "";
  const entryPosix = toPosix(relative(rootReal, entryAbs));
  const imports = [];
  for (const inputKey of Object.keys(result.metafile?.inputs ?? {})) {
    const abs = resolve(rootReal, inputKey);
    const rel = toPosix(relative(rootReal, abs));
    await projectPath(rootReal, rel);
    if (micro && !isMicroAllowed(rootReal, entryDir, abs))
      throw Error("Micro mode disallows import: " + rel);
    if (rel !== entryPosix) imports.push(rel);
  }
  imports.sort();

  if(project){
    imports.push(...project.imports)
    const renderers=imports.map(f=>f.match(/(?:^|\/)2d\/(canvas|webgl2|webgpu|paint|gl-frame|gpu-frame)\.mjs$/)?.[1]).filter(Boolean)
    const family={paint:"canvas","gl-frame":"webgl2","gpu-frame":"webgpu"}
    if(renderers.some(r=>(family[r]??r)!==project.renderer))throw Error('Renderer conflicts with project manifest')
  }
  let html = buildHtml(js,project);
  if (template) {
    if (micro) throw Error("Micro builds use the single-sprite host");
    const path = await projectPath(rootReal, template);
    const source = await readFile(path, "utf8");
    const expected = '<script type="module" src="./'+toPosix(relative(dirname(path),entryAbs))+'"></script>';
    if (!source.includes(expected)) throw Error("Missing entry tag "+expected);
    html = source.replace(expected, () => '<script type="module">'+js.replace(/<\/script/gi, "<\\/script")+'</script>');
    imports.push(template);
  }
  const htmlSizes = measure(html);
  const jsSizes = measure(js);
  return {
    js,
    html,
    imports,
    sizes: {
      raw: htmlSizes.raw,
      gzip: htmlSizes.gzip,
      brotli: htmlSizes.brotli,
      html: htmlSizes,
      js: jsSizes,
    },
  };
}

async function launchChrome(chromium) {
  if (process.env.CHROME_PATH) {
    return chromium.launch({
      executablePath: process.env.CHROME_PATH,
      headless: true,
      args: CHROME_ARGS,
    });
  }
  try {
    return await chromium.launch({
      channel: "chrome",
      headless: true,
      args: CHROME_ARGS,
    });
  } catch (firstErr) {
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      chromium.executablePath(),
    ].filter(Boolean);
    for (const executablePath of candidates) {
      if (await exists(executablePath)) {
        return chromium.launch({
          executablePath,
          headless: true,
          args: CHROME_ARGS,
        });
      }
    }
    throw firstErr;
  }
}

async function waitFrame(page) {
  await page.evaluate(
    () =>
      new Promise((ok) =>
        requestAnimationFrame(() => requestAnimationFrame(ok)),
      ),
  );
}

async function runInBrowser(html, actions, capturePng, template) {
  const { chromium } = loadPlaywright();
  const body = Buffer.from(html, "utf8");
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res
        .writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        })
        .end(body);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((ok, bad) =>
    server.listen(0, "127.0.0.1", (err) => (err ? bad(err) : ok())),
  );
  const { port } = server.address();
  const origin = "http://127.0.0.1:" + port;

  const urls = [];
  const blockedUrls = [];
  const errors = [];
  let browser;
  let context;
  try {
    browser = await launchChrome(chromium);
    context = await browser.newContext({
      viewport: template ? {width:1100,height:740} : { width: CANVAS_W, height: CANVAS_H },
      deviceScaleFactor: 1,
      serviceWorkers: "block",
    });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      urls.push(url);
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        blockedUrls.push(url);
        return route.abort("blockedbyclient");
      }
      if (
        parsed.origin === origin &&
        (parsed.pathname === "/" || parsed.pathname === "/index.html")
      ) {
        return route.continue();
      }
      blockedUrls.push(url);
      return route.abort("blockedbyclient");
    });

    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e?.message || e)));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await page.goto(origin + "/", { waitUntil: "load" });
    await waitFrame(page);

    for (const action of actions) {
      if (action.restart) {
        const handled = await page.evaluate(async () => {
          if (typeof globalThis.game?.restart === "function") {
            await globalThis.game.restart();
            return true;
          }
          return false;
        });
        if (!handled) {
          await page.reload({ waitUntil: "load" });
        }
        await waitFrame(page);
      } else {
        const box = await page.evaluate(() => {
          const el = document.getElementById("game");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            bw: el.width || r.width,
            bh: el.height || r.height,
          };
        });
        if (!box || box.width <= 0 || box.height <= 0)
          throw Error("Canvas #game not visible");
        const rawX = box.left + (action.x / box.bw) * box.width;
        const rawY = box.top + (action.y / box.bh) * box.height;
        const clientX = Math.min(box.left + box.width - 0.01, Math.max(box.left, rawX));
        const clientY = Math.min(box.top + box.height - 0.01, Math.max(box.top, rawY));
        await page.mouse.click(clientX, clientY);
        await waitFrame(page);
      }
    }

    const state = await page.evaluate(async () => {
      const g = globalThis.game;
      if (!g || typeof g.state !== "function") return null;
      const value = await g.state();
      return value === undefined ? null : JSON.parse(JSON.stringify(value));
    });

    const png = capturePng ? await page.screenshot({ type: "png" }) : null;
    return { urls, blockedUrls, errors, state, png };
  } finally {
    await context?.close();
    await browser?.close();
    await new Promise((ok) => server.close(ok));
  }
}

export async function runTwo(
  root,
  { op, entry, out, actions = [], micro = false, template } = {},
  project = null,
) {
  if (!OPS.has(op)) throw Error("Unknown op: " + op);
  if (typeof micro !== "boolean") throw Error("Expected boolean micro");
  if (typeof entry !== "string" || !/\.(mjs|ts)$/.test(entry))
    throw Error("Expected project-relative .mjs or .ts entry");

  const normalizedActions = validateActions(actions);
  const rootReal = await realpath(root);
  const entryAbs = await projectPath(rootReal, entry);
  const entryStat = await stat(entryAbs);
  if (!entryStat.isFile()) throw Error("Entry is not a file: " + entry);

  const needsOut = op !== "inspect";
  if (needsOut && (typeof out !== "string" || !out))
    throw Error("Expected project-relative out directory");
  if (out !== undefined) await projectPath(rootReal, out);

  const entryPosix = toPosix(relative(rootReal, entryAbs));
  const bundled = await bundleEntry(rootReal, entryPosix, entryAbs, micro, template, project);

  const report = {
    op,
    entry: entryPosix,
    out: out !== undefined ? toPosix(relative(rootReal, await projectPath(rootReal, out))) : null,
    micro,
    imports: bundled.imports,
    sizes: bundled.sizes,
    files: {},
    urls: [],
    blockedUrls: [],
    actions: normalizedActions,
    state: null,
    errors: [],
  };

  if (op === "inspect") return report;

  const htmlRel = join(out, "index.html");
  const htmlAbs = await projectPath(rootReal, htmlRel);
  await atomicWrite(htmlAbs, bundled.html);
  report.files.html = toPosix(relative(rootReal, htmlAbs));

  if (op === "run" || op === "snapshot" || op === "action") {
    const capturePng = op === "snapshot" || op === "action";
    const run = await runInBrowser(bundled.html, normalizedActions, capturePng, template);
    report.urls = run.urls;
    report.blockedUrls = run.blockedUrls;
    report.errors = run.errors;
    report.state = run.state;
    if (run.png) {
      const pngRel = join(out, "snapshot.png");
      const pngAbs = await projectPath(rootReal, pngRel);
      await atomicWrite(pngAbs, run.png);
      report.files.png = toPosix(relative(rootReal, pngAbs));
    }
  }

  const reportRel = join(out, "report.json");
  const reportAbs = await projectPath(rootReal, reportRel);
  report.files.report = toPosix(relative(rootReal, reportAbs));
  await atomicWrite(reportAbs, JSON.stringify(report, null, 2) + "\n");
  return report;
}
