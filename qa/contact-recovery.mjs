import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { serve } from "../tools/project.mjs";
const { chromium } = createRequire(
  new URL("../tools/package.json", import.meta.url),
)("playwright-core");
const site = await serve(process.argv[2]);
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  for (const backend of ["webgl2", "webgpu"]) {
    const page = await browser.newPage();
    await page.goto(site.url + "/?paused&renderer=" + backend);
    await page.waitForFunction(() => window.engine || window.engineError);
    await page.evaluate(() => {
      if (window.engineError) throw Error(window.engineError);
      engine.setCrowd({ ada: false, lev: false }, { near: 0.1, far: 0.2 });
      engine.setPoseSmoothing(true);
      engine.setPoseContactLead(2);
      engine.setReaches({
        ada: [
          {
            upper: 8,
            lower: 9,
            tip: [0, -0.2, 0],
            target: "lev",
            pole: [0, -1, 1],
          },
        ],
      });
      engine.setPosePoints({
        hand: { entity: "ada", node: 9, offset: [0, -0.2, 0] },
      });
      engine.setPoseContacts({ ada: [[0, 10]] });
    });
    const count = () =>
      page.evaluate(() => {
        engine.step(1 / 60, {});
        if (!engine.posePoints()?.hand?.every(Number.isFinite))
          throw Error("Missing tracked hand");
        if (engine.stats().graphics.appliedReaches !== 1)
          throw Error("Missing reach");
        return engine.stats().graphics.contactSamples;
      });
    async function restore() {
      const previous = await page.evaluate(
        () => engine.graphicsStatus().restores,
      );
      if (backend === "webgpu")
        await page.evaluate(() => engine.retryGraphics());
      else
        await page.evaluate(() => {
          const canvas = document.querySelector("canvas"),
            ext = canvas
              .getContext("webgl2")
              .getExtension("WEBGL_lose_context");
          canvas.addEventListener(
            "webglcontextlost",
            () => setTimeout(() => ext.restoreContext(), 100),
            { once: true },
          );
          ext.loseContext();
        });
      await page.waitForFunction(
        (n) =>
          engine.graphicsStatus().restores > n || engine.graphicsStatus().error,
        previous,
        { timeout: 15000 },
      );
      assert.equal(
        await page.evaluate(() => engine.graphicsStatus().error),
        null,
      );
    }
    assert.equal(await count(), 1);
    await restore();
    assert.equal(await count(), 1);
    await page.evaluate(() => engine.setPoseContacts({ ada: [[1, 2]] }));
    const approaching = () =>
      page.evaluate(() => {
        engine.step(1 / 60, {});
        return engine.stats().graphics.approachSamples;
      });
    assert.equal(await approaching(), 1);
    await restore();
    assert.equal(await approaching(), 1);
    await page.evaluate(() => {
      engine.setCrowd({ lev: false });
      engine.setCrowd({ ada: false, lev: false }, { near: 0.1, far: 0.2 });
    });
    assert.equal(await count(), 0);
    await restore();
    assert.equal(await count(), 0);
    assert.equal(await approaching(), 0);
    console.log(backend, "restored active contact and preserved removal");
    await page.close();
  }
} finally {
  await browser?.close();
  await site.stop();
}
