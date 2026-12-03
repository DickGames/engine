// Run after web/build.sh OUTPUT. Tests real GPU submissions on both web backends.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { serveRoots } from './http.mjs';
const { chromium } = createRequire(new URL('../tools/package.json', import.meta.url))('playwright-core');
const { server, port } = await serveRoots({ pkg: resolve(process.argv[2]) }, undefined, (_, res, url) => {
  if (url.pathname !== '/') return false;
  res.setHeader('Content-Type', 'text/html');
  res.end('<canvas width="320" height="240"></canvas>');
  return true;
});
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader'] });
  for (const gl of [false, true]) {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + port);
    const result = await page.evaluate(async gl => {
      const { default: init, Viewer } = await import('/pkg/game_viewer.js');
      await init();
      const viewer = await Viewer.create(document.querySelector('canvas'), gl);
      try {
        const entities = Array.from({ length: 10000 }, (_, i) => ({
          position: [(i % 100 - 50) / 100, (Math.floor(i / 100) - 50) / 100, 0],
          scale: [.008, .008, .008],
        }));
        const camera = { eye: [0, 0, 3], target: [0, 0, 0], ortho_height: 2 };
        function draw() {
          viewer.render(JSON.stringify({ entities, camera }), 0);
          return JSON.parse(viewer.stats()).instanceUploadBytes;
        }
        const cold = draw();
        camera.eye[0] += .05;
        const pan = draw();
        entities[500].position[0] += .1;
        const move = draw();
        entities[30].position[0] += .02;
        entities[5030].position[1] += .02;
        const sparse = draw();
        viewer.set_incremental_uploads(false);
        const full = draw();
        viewer.set_incremental_uploads(true);
        const resumed = draw();
        entities.length = 1;
        draw();
        entities.push({ position: [0, 0, 0] });
        const added = draw();
        return { backend: viewer.backend(), cold, pan, move, sparse, full, resumed, added };
      } finally { viewer.free(); }
    }, gl);
    console.log(result);
    assert.equal(result.backend, gl ? 'Gl' : 'BrowserWebGpu');
    assert.equal(result.cold, result.full);
    assert.equal(result.pan, 0);
    assert.equal(result.resumed, 0);
    assert(result.move > 0 && result.move * 10000 === result.full);
    assert.equal(result.added, result.move);
    assert.equal(result.sparse, 2 * result.move);
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
