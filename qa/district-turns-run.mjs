import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { serveRoots } from "./http.mjs";
const { chromium } = createRequire(
  new URL("../tools/package.json", import.meta.url),
)("playwright-core");
const [dist, out, backend = "webgl2", n = "1000"] = process.argv.slice(2),
  turns = Number(n);
if (
  !out ||
  !["webgl2", "webgpu"].includes(backend) ||
  !Number.isInteger(turns) ||
  turns < 250
)
  throw Error("Pass city dist, report path, backend and at least 250 turns");
const script = await readFile(new URL("./district-turns.mjs", import.meta.url));
const world = JSON.parse(await readFile(join(dist, "districts/manifest.json")));
const network = {
  delayMs: 80,
  bytesPerSecond: 524288,
  chunk: 4096,
  requests: 0,
  failed: 0,
  aborted: 0,
  sent: 0,
  complete: 0,
};
let available = 0;
const site = await serveRoots(
  { city: dist },
  undefined,
  async (req, res, url) => {
    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html");
      res.end('<canvas width="480" height="270"></canvas>');
      return true;
    }
    if (url.pathname === "/turns.mjs") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(script);
      return true;
    }
    const prefix = "/city/districts/objects/";
    if (!url.pathname.startsWith(prefix)) return false;
    const key = url.pathname.slice(prefix.length);
    if (!Object.hasOwn(world.resources, key)) {
      res.writeHead(404).end();
      return true;
    }
    network.requests++;
    res.on("close", () => {
      if (!res.writableFinished) network.aborted++;
    });
    await sleep(network.delayMs);
    if (res.destroyed) return true;
    if (!network.failed && key === world.districts[1].scene) {
      network.failed++;
      res.writeHead(503).end();
      return true;
    }
    const data = await readFile(join(dist, "districts/objects", key));
    res.writeHead(200, {
      "Content-Length": data.length,
      "Cache-Control": "no-store",
    });
    for (let i = 0; i < data.length; i += network.chunk) {
      const chunk = data.subarray(i, i + network.chunk);
      available =
        Math.max(available, performance.now()) +
        (1000 * chunk.length) / network.bytesPerSecond;
      await sleep(Math.max(0, available - performance.now()));
      if (res.destroyed) return true;
      res.write(chunk);
      network.sent += chunk.length;
    }
    network.complete++;
    res.end();
    return true;
  },
);
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("checkpoint", (s) =>
    console.log(
      s.reversals,
      s.crossings,
      s.supports,
      s.meshes,
      s.gameWasm,
      s.viewerWasm,
    ),
  );
  await page.goto("http://127.0.0.1:" + site.port);
  const report = await page.evaluate(
    async (options) => (await import("/turns.mjs")).runTurns(options),
    { backend, turns },
  );
  if (errors.length || network.failed !== 1 || !network.aborted)
    throw Error(JSON.stringify({ errors, network }));
  report.network = network;
  report.inputs = {};
  for (const path of [
    "game_bg.wasm",
    "game_viewer_bg.wasm",
    "districts/manifest.json",
    "districts/districts.mjs",
  ])
    report.inputs[path] = createHash("sha256")
      .update(await readFile(join(dist, path)))
      .digest("hex");
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(report.frames, report.p95, network);
} finally {
  await browser?.close();
  site.server.close();
  site.server.closeAllConnections();
}
