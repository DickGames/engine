import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { serveRoots } from "./http.mjs";
const require = createRequire(
  new URL("../tools/package.json", import.meta.url),
);
const { chromium } = require("playwright-core"),
  { NodeIO } = require("@gltf-transform/core");
const [dist, out, backend] = process.argv.slice(2);
if (!out || !["webgl2", "webgpu"].includes(backend))
  throw Error("Pass Switchpost export, report and backend");
const source = await readFile(
  new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
);
const doc = await new NodeIO().readBinary(source),
  root = doc.getRoot();
const node = root.listNodes().findIndex((n) => n.getName() === "forearmR");
const clip = root.listAnimations().find((a) => a.getName() === "Wave");
// Compute the intended grip independently from the authored second key.
// The object follows a fixed trajectory and never follows renderer feedback.
for (const c of clip.listChannels()) {
  if (
    c.getTargetPath() !== "rotation" ||
    Math.abs(c.getSampler().getInput().getScalar(1) - 0.275) > 1e-6
  )
    throw Error("Unexpected reference key");
  c.getTargetNode().setRotation(c.getSampler().getOutput().getElement(1, []));
}
const m = root.listNodes()[node].getWorldMatrix(),
  offset = [0, -0.2, 0],
  origin = [-0.15, 0.03, 0.1];
const goal = origin.map((x, i) => x + m[12 + i] + m[4 + i] * offset[1]);
const site = await serveRoots({ pkg: dist }, undefined, (_, res, url) => {
  if (url.pathname === "/actor") {
    res.end(source);
    return true;
  }
  if (url.pathname !== "/") return false;
  res.setHeader("Content-Type", "text/html");
  res.end('<canvas width="320" height="320"></canvas>');
  return true;
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + site.port);
  const report = await page.evaluate(
    async ({ backend, node, offset, origin, goal }) => {
      const { default: init, Viewer } = await import("/pkg/game_viewer.js");
      await init();
      const bytes = new Uint8Array(await (await fetch("/actor")).arrayBuffer());
      const events = [73, 139, 205],
        runs = [];
      for (const mode of ["full", "smooth", "lead", "depthMiss"]) {
        const v = await Viewer.create(
          document.querySelector("canvas"),
          backend === "webgl2",
        );
        if (v.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
          throw Error("Backend unavailable");
        v.install_glb("actor", bytes);
        v.set_crowd(
          JSON.stringify({ actor: mode === "full" }),
          1,
          2,
          0.1,
          24,
          10,
          false,
        );
        v.set_pose_smoothing(true);
        if (["lead", "depthMiss"].includes(mode)) {
          v.set_pose_contact_lead(0.2);
          v.set_pose_contacts(
            JSON.stringify({
              actor: events.map((i) => [(i - 2) / 60, (i + 2) / 60]),
            }),
          );
        }
        v.set_pose_points(
          JSON.stringify({
            hand: { entity: "actor", node, offset },
            grip: { entity: "handle", offset: [0, 0, 0.5] },
          }),
        );
        const layer = { clip: "Wave", weight: 1, looping: true, time: 0 };
        const handle = {
          id: "handle",
          shape: "box",
          scale: [0.04, 0.04, 0.1],
          color: [0, 1, 0, 1],
        };
        const frame = {
          camera: { eye: [0, 1, 6], target: [0, 1, 0], ortho_height: 2 },
          lighting: { shadows: false },
          entities: [
            {
              id: "actor",
              asset: "actor",
              position: origin,
              animation_layers: [layer],
            },
            handle,
          ],
        };
        const samples = [];
        for (let i = 0; i <= 210; i++) {
          layer.time = i / 60 + 0.275 - 7 / 60;
          const dz =
            0.22 * Math.sin(((i - 73) * Math.PI) / 66) +
            (mode === "depthMiss" ? 0.12 : 0);
          handle.position = [goal[0], goal[1], goal[2] + dz - 0.05];
          v.render(JSON.stringify(frame), i / 60);
          const { hand, grip } = JSON.parse(v.pose_points());
          if (!hand || !grip || Math.abs(grip[2] - goal[2] - dz) > 1e-5)
            throw Error("Point missing or incorrect");
          if (events.some((t) => Math.abs(i - t) <= 4)) {
            const delta = hand.map((x, j) => x - grip[j]);
            samples.push({
              frame: i,
              hand,
              grip,
              metres: Math.hypot(...delta),
              projectedMetres: Math.hypot(...delta.slice(0, 2)),
            });
          }
        }
        const hits = samples.filter((p) => events.includes(p.frame));
        for (const p of hits) {
          if (mode === "depthMiss") {
            if (Math.abs(p.metres - 0.12) > 1e-5 || p.projectedMetres > 1e-5)
              throw Error("Depth control failed");
          } else if (mode !== "smooth" && p.metres > 1e-5)
            throw Error("Missed authored grip " + JSON.stringify(p));
        }
        handle.visible = false;
        v.render(JSON.stringify(frame), 211 / 60);
        if (JSON.parse(v.pose_points()).grip !== null)
          throw Error("Stale hidden grip");
        v.free();
        runs.push({ mode, distances: hits.map((p) => p.metres), samples });
      }
      return {
        backend,
        browser: navigator.userAgent,
        node,
        offset,
        origin,
        goal,
        events,
        runs,
      };
    },
    { backend, node, offset, origin, goal },
  );
  const hash = (b) => createHash("sha256").update(b).digest("hex");
  report.viewer = hash(await readFile(join(dist, "game_viewer_bg.wasm")));
  report.source = hash(source);
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(
    backend,
    report.runs.map((r) => [r.mode, r.distances]),
  );
} finally {
  await browser?.close();
  site.server.close();
  site.server.closeAllConnections();
}
