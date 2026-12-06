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
      // Move a rotated handle independently of the animation. Alternate
      // entity order, track the displayed joints and check actual pixels.
      const canvas = document.querySelector("canvas");
      const v = await Viewer.create(canvas, backend === "webgl2");
      if (v.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
        throw Error("Wrong backend");
      v.install_glb("actor", bytes);
      v.set_crowd(JSON.stringify({ actor: false }), 1, 2, 0.1, 24, 10, false);
      v.set_pose_smoothing(true);
      const actor = {
        id: "actor",
        asset: "actor",
        position: origin,
        animation_layers: [{ clip: "Wave", weight: 1, looping: true, time: 0 }],
      };
      const handle = {
        id: "handle",
        shape: "box",
        scale: [0.04, 0.04, 0.1],
        rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
        color: [0, 1, 0, 1],
        position: [0, 0, 0],
      };
      const scene = {
        camera: { eye: [0, 1, 6], target: [0, 1, 0], ortho_height: 2 },
        lighting: { shadows: false },
        entities: [actor, handle],
      };
      const draw = (t) => {
        v.render(JSON.stringify(scene), t);
        return JSON.parse(v.pose_points());
      };
      const chain = {
        upper: node - 1,
        lower: node,
        tip: offset,
        target: "handle",
        offset: [0, 0, 0.5],
        pole: [0, -1, 1],
      };
      v.set_pose_points(
        JSON.stringify({
          shoulder: { entity: "actor", node: node - 1 },
          elbow: { entity: "actor", node },
          hand: { entity: "actor", node, offset },
          grip: { entity: "handle", offset: chain.offset },
        }),
      );
      const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
      const initial = draw(0),
        base = initial.shoulder;
      const lengths = [
        distance(base, initial.elbow),
        distance(initial.elbow, initial.hand),
      ];
      const set = (enabled) =>
        v.set_reaches(JSON.stringify(enabled ? { actor: [chain] } : {}));
      const ctx = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true });
      ctx.canvas.width = ctx.canvas.height = 320;
      const pixels = () => {
        ctx.drawImage(canvas, 0, 0);
        return ctx.getImageData(0, 0, 320, 320).data;
      };
      const tracking = {
        frames: 180,
        maxError: 0,
        maxLengthChange: 0,
        lengths,
        reused: 0,
        samples: [],
      };
      set(true);
      for (let i = 0; i < tracking.frames; i++) {
        const t = i / 60;
        actor.animation_layers[0].time = t;
        scene.entities.reverse();
        handle.position = [
          base[0] + 0.18 + 0.045 * Math.sin(5 * t),
          base[1] + 0.09 * Math.cos(4 * t),
          base[2] + 0.13 * Math.sin(3 * t),
        ];
        const p = draw(t),
          stats = JSON.parse(v.stats());
        if (stats.appliedReaches !== 1 || stats.skippedReaches !== 0)
          throw Error("Chain skipped");
        tracking.reused += stats.reusedActors;
        tracking.maxError = Math.max(
          tracking.maxError,
          distance(p.hand, p.grip),
        );
        tracking.maxLengthChange = Math.max(
          tracking.maxLengthChange,
          Math.abs(distance(p.shoulder, p.elbow) - lengths[0]),
          Math.abs(distance(p.elbow, p.hand) - lengths[1]),
        );
        if (i % 30 === 0) tracking.samples.push({ frame: i, ...p });
      }
      if (
        !tracking.reused ||
        tracking.maxError > 1e-5 ||
        tracking.maxLengthChange > 1e-5
      )
        throw Error(JSON.stringify(tracking));
      const time = 179 / 60,
        corrected = pixels();
      set(false);
      const released = draw(time),
        plain = pixels();
      tracking.changedPixels = 0;
      for (let i = 0; i < plain.length; i += 4)
        if (
          Math.abs(plain[i] - corrected[i]) +
            Math.abs(plain[i + 1] - corrected[i + 1]) +
            Math.abs(plain[i + 2] - corrected[i + 2]) >
          9
        )
          tracking.changedPixels++;
      if (
        tracking.changedPixels < 20 ||
        distance(released.hand, released.grip) < 0.01
      )
        throw Error("Release did not restore the source pose");
      set(true);
      handle.visible = false;
      if (
        distance(draw(time).hand, released.hand) > 1e-5 ||
        JSON.parse(v.stats()).skippedReaches !== 1
      )
        throw Error("Hidden target retained");
      handle.visible = true;
      handle.position = [base[0] + 1, base[1], base[2]];
      const far = draw(time);
      tracking.unreachableGap = distance(far.hand, far.grip);
      if (
        Math.abs(distance(far.shoulder, far.hand) - lengths[0] - lengths[1]) >
          1e-5 ||
        tracking.unreachableGap < 0.5
      )
        throw Error("Unreachable target stretched the arm");
      v.free();
      return {
        tracking,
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
