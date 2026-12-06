// A second skinned layer over the public Surveyor torso. Compare packed actors
// against independently rendered parts at the same pose on every frame.
import { createRequire } from "node:module";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { serveRoots } from "./http.mjs";
import { packSkinned } from "../tools/skinned-outfit.mjs";
const require = createRequire(
  new URL("../tools/package.json", import.meta.url),
);
const { NodeIO } = require("@gltf-transform/core"),
  { chromium } = require("playwright-core");
const [dist, out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const body = await readFile(
  new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
);
const io = new NodeIO(),
  doc = await io.readBinary(body);
const p = doc.getRoot().listMeshes()[0].listPrimitives()[0],
  pos = p.getAttribute("POSITION");
const indices = p.getIndices().getArray(),
  keep = [];
for (let i = 0; i < indices.length; i += 3) {
  const tri = Array.from(indices.slice(i, i + 3));
  if (
    tri.every((j) => {
      const [, y] = pos.getElement(j, []);
      return y > 0.49 && y < 1.04;
    })
  )
    keep.push(...tri);
}
if (!keep.length) throw Error("Empty jacket");
p.getIndices().setArray(Uint16Array.from(keep));
for (let i = 0; i < pos.getCount(); i++) {
  const [x, y, z] = pos.getElement(i, []);
  pos.setElement(i, [x * 1.09, 0.78 + (y - 0.78) * 1.04, z * 1.14]);
}
const jacket = await io.writeBinary(doc);
const colors = { red: [1, 0.125, 0.125], blue: [0.125, 0.25, 1] };
const files = new Map([
  ["body", body],
  ["jacket", jacket],
]);
for (const [key, tint] of Object.entries(colors)) {
  const { output, stats } = await packSkinned([
    { bytes: body },
    { bytes: jacket, tint },
  ]);
  if (stats.after !== 1) throw Error("Jacket failed to merge");
  files.set(key, output);
}
const site = await serveRoots({ pkg: dist }, undefined, async (_, res, url) => {
  const key = url.pathname.slice(1);
  if (!key) {
    res.setHeader("Content-Type", "text/html");
    res.end('<canvas width="480" height="320"></canvas>');
    return true;
  }
  if (files.has(key)) {
    res.end(files.get(key));
    return true;
  }
  return false;
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  for (const gl of [true, false]) {
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:" + site.port);
    const result = await page.evaluate(
      async ({ gl, colors }) => {
        const { default: init, Viewer } = await import("/pkg/game_viewer.js"),
          { outfitStream } = await import("/pkg/resource-stream.mjs");
        await init();
        const canvas = document.querySelector("canvas"),
          viewer = await Viewer.create(canvas, gl);
        if (viewer.backend() !== (gl ? "Gl" : "BrowserWebGpu"))
          throw Error("Wrong renderer");
        const ctx = document
          .createElement("canvas")
          .getContext("2d", { willReadFrequently: true });
        ctx.canvas.width = 480;
        ctx.canvas.height = 320;
        const bytes = async (k, signal) =>
          new Uint8Array(
            await (await fetch("/" + k, { signal })).arrayBuffer(),
          );
        for (const k of ["body", "jacket"])
          viewer.install_glb("ref-" + k, await bytes(k));
        let release,
          delay = new Promise((resolve) => {
            release = resolve;
          }),
          failure;
        const stream = outfitStream({
          budget: 3,
          limit: 3,
          load: async (k, signal) => {
            if (k === "blue") await delay;
            return bytes(k, signal);
          },
          install: (k, b) => viewer.install_glb(k, b),
          unload: (k) => viewer.unload_glb(k),
          onError: (_, e) => {
            failure = e;
          },
        });
        const draw = (entities, t) => {
          viewer.render(
            JSON.stringify({
              camera: {
                eye: [0, 1, 4],
                target: [0, 0.68, 0],
                ortho_height: 1.85,
              },
              lighting: {
                shadows: true,
                shadow_bounds: [
                  [-3, -2, -3],
                  [3, 4, 3],
                ],
              },
              entities,
            }),
            t,
          );
          ctx.drawImage(canvas, 0, 0);
          return ctx.getImageData(0, 0, 480, 320).data;
        };
        const roster = (a, b) => [
          ["a", [a]],
          ["b", [b]],
        ];
        let shown;
        for (let i = 0; i < 120; i++) {
          shown = stream.advance(
            roster("body", "body"),
            await new Promise(requestAnimationFrame),
          ).active;
          if (shown.size === 2) break;
        }
        const snapshots = {};
        const changes = [];
        let previous = "",
          maxChanged = 0,
          independent = false,
          seenBlue = false,
          proof = 0;
        for (let i = 0; i < 100; i++) {
          if (i === 42) release();
          const target =
            i < 10
              ? roster("body", "body")
              : i < 75
                ? roster("blue", "red")
                : roster("body", "body");
          shown = stream.advance(
            target,
            await new Promise(requestAnimationFrame),
          ).active;
          if (failure) throw failure;
          if (shown.size !== 2) throw Error("Actor disappeared");
          const keys = [shown.get("a")[0], shown.get("b")[0]],
            state = keys.join();
          if (state !== previous) {
            changes.push({ frame: i, state });
            previous = state;
          }
          independent ||= i < 42 && state === "body,red";
          seenBlue ||= state === "blue,red";
          const t = i / 60;
          const actors = keys.map((asset, j) => ({
            id: "actor" + j,
            asset,
            position: [j * 1.3 - 0.65 + 0.12 * Math.sin(4 * t), 0, 0],
            animation_layers: [
              { clip: "Wave", time: t + j * 0.37, weight: 1, looping: true },
            ],
          }));
          const ref = actors.flatMap((e) => [
            { ...e, asset: "ref-body" },
            ...(e.asset === "body"
              ? []
              : [
                  {
                    ...e,
                    id: e.id + "coat",
                    asset: "ref-jacket",
                    color: [...colors[e.asset], 1],
                  },
                ]),
          ]);
          const actual = draw(actors, t);
          if ([5, 30, 60, 95].includes(i)) snapshots[i] = canvas.toDataURL();
          if (i === 60) {
            const bare = draw(
              ref.filter((e) => e.asset === "ref-body"),
              t,
            );
            for (let j = 0; j < bare.length; j += 4)
              if (Math.abs(actual[j] - bare[j]) > 8) proof++;
          }
          const expected = draw(ref, t);
          let changed = 0;
          for (let j = 0; j < actual.length; j += 4)
            if (
              Math.max(
                ...[0, 1, 2].map((c) =>
                  Math.abs(actual[j + c] - expected[j + c]),
                ),
              ) > 2
            )
              changed++;
          maxChanged = Math.max(maxChanged, changed);
          if (changed > 0)
            throw Error("Pose or tint mismatch " + i + " " + changed);
        }
        stream.dispose();
        if (
          !independent ||
          !seenBlue ||
          previous !== "body,body" ||
          proof < 100 ||
          stream.stats.resident
        )
          throw Error("Incomplete route " + JSON.stringify({ changes, proof }));
        const backend = viewer.backend();
        viewer.free();
        return {
          snapshots,
          backend,
          browser: navigator.userAgent,
          frames: 100,
          changes,
          maxChanged,
          jacketPixels: proof,
        };
      },
      { gl, colors },
    );
    for (const [i, url] of Object.entries(result.snapshots))
      await writeFile(
        join(out, result.backend + "-" + i + ".png"),
        Buffer.from(url.split(",")[1], "base64"),
      );
    delete result.snapshots;
    console.log(result);
    await writeFile(
      join(out, result.backend + ".json"),
      JSON.stringify(result, null, 2) + "\n",
    );
    await page.close();
  }
} finally {
  await browser?.close();
  site.server.close();
}
