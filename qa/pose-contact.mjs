// Measure the rendered hand crossing a horizontal line, including sparse pose delay.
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
const [dist, out, backend, scenario = "fixed"] = process.argv.slice(2);
if (
  !["fixed", "moving"].includes(scenario) ||
  !out ||
  !["webgl2", "webgpu"].includes(backend)
)
  throw Error("Pass viewer directory, report and backend");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const io = new NodeIO(),
  source = await readFile(
    new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
  );
const doc = await io.readBinary(source),
  root = doc.getRoot(),
  p = root.listMeshes()[0].listPrimitives()[0];
const joint = root
  .listSkins()[0]
  .listJoints()
  .findIndex((n) => n.getName() === "forearmR");
const color = p.getAttribute("COLOR_0");
for (let i = 0; i < color.getCount(); i++) {
  const hand =
    p.getAttribute("JOINTS_0").getElement(i, [])[0] === joint &&
    p.getAttribute("POSITION").getElement(i, [])[1] < 0.61;
  color.setElement(i, hand ? [1, 0, 0, 1] : [0, 0, 0, 1]);
}
const bytes = await io.writeBinary(doc);
const site = await serveRoots({ pkg: dist }, undefined, (_, res, url) => {
  if (url.pathname === "/hand") {
    res.end(bytes);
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
    async ({ backend, scenario }) => {
      const { default: init, Viewer } = await import("/pkg/game_viewer.js");
      await init();
      const canvas = document.querySelector("canvas"),
        ctx = document
          .createElement("canvas")
          .getContext("2d", { willReadFrequently: true });
      ctx.canvas.width = ctx.canvas.height = 320;
      const bytes = new Uint8Array(await (await fetch("/hand")).arrayBuffer());
      const layer = { clip: "Wave", time: 0, weight: 1, looping: true };
      const frame = {
        camera: { eye: [0, 1, 6], target: [0, 0.75, 0], ortho_height: 1.9 },
        lighting: { shadows: false },
        entities: [
          {
            id: "actor",
            asset: "model",
            position: [0, 0, 0],
            animation_layers: [layer],
          },
        ],
      };
      const moving = scenario === "moving";
      const target = {
        id: "target",
        shape: "box",
        position: [0, 1.15, -0.3],
        scale: [1.7, 0.015, 0.015],
        color: [0, 1, 0, 1],
      };
      if (moving) frame.entities.push(target);
      const targetY = [];
      const runs = [],
        windows = [];
      let line, events;
      for (const mode of [
        "full",
        "hold",
        "smooth",
        "holdContact",
        "contact",
        "lead",
      ]) {
        const protectedPose =
          mode === "contact" || mode === "holdContact" || mode === "lead";
        const v = await Viewer.create(canvas, backend === "webgl2");
        if (v.backend() !== (backend === "webgl2" ? "Gl" : "BrowserWebGpu"))
          throw Error("Wrong backend");
        v.install_glb("model", bytes);
        v.set_crowd(
          JSON.stringify({ actor: mode === "full" }),
          1,
          2,
          0.1,
          24,
          10,
          false,
        );
        v.set_pose_smoothing(["smooth", "contact", "lead"].includes(mode));
        if (mode === "lead") v.set_pose_contact_lead(0.2);
        if (protectedPose)
          v.set_pose_contacts(
            JSON.stringify({
              actor: windows.map((pair) => pair.map((i) => i / 60)),
            }),
          );
        const y = [];
        let samples = 0,
          approaches = 0,
          contacts = 0,
          uploads = 0;
        for (let i = 0; i < 264; i++) {
          layer.time = i / 60;
          target.position[1] = 1.135 + 0.018 * Math.sin((i * 2 * Math.PI) / 91);
          v.render(JSON.stringify(frame), layer.time);
          ctx.drawImage(canvas, 0, 0);
          const pixels = ctx.getImageData(0, 0, 320, 320).data;
          let n = 0,
            sum = 0;
          for (let k = 0; k < pixels.length; k += 4)
            if (
              pixels[k] > pixels[k + 1] + 45 &&
              pixels[k] > pixels[k + 2] + 45
            ) {
              n++;
              sum += Math.floor(k / 1280);
            }
          if (moving) {
            // Read the exposed left end of the horizontal bar, away from the actor.
            let rows = 0,
              total = 0;
            for (let row = 0; row < 320; row++) {
              const k = (row * 320 + 38) * 4;
              if (
                pixels[k + 1] > pixels[k] + 45 &&
                pixels[k + 1] > pixels[k + 2] + 45
              ) {
                rows++;
                total += row;
              }
            }
            if (!rows) throw Error("Moving target missing");
            if (mode === "full") targetY.push(total / rows);
            else if (targetY[i] !== total / rows)
              throw Error("Target trajectory changed");
          }
          if (n < 4) throw Error("Hand marker lost at " + i);
          y.push(Number((sum / n).toFixed(4)));
          const s = JSON.parse(v.stats());
          approaches += s.approachSamples;
          samples += s.sampledActors;
          contacts += s.contactSamples;
          uploads += s.paletteUploadBytes;
          if (protectedPose) {
            const active = windows.some(([a, b]) => i >= a && i <= b);
            if (
              s.contactSamples !== Number(active) ||
              (active && y[i] !== runs[0].y[i])
            )
              throw Error("Incorrect contact at " + i);
          }
        }
        v.free();
        if (mode === "full") line = (Math.max(...y) + Math.min(...y)) / 2;
        const crossings = y
          .map((v, i) => v - (moving ? targetY[i] : line))
          .flatMap((v, i, gaps) => (i && gaps[i - 1] > 0 && v <= 0 ? [i] : []))
          .filter((i) => i >= 66 && i < 250);
        if (mode === "full") {
          events = crossings;
          if (events.length < 2) throw Error("Insufficient crossings");
          for (const i of events) windows.push([i - 2, i + 2]);
        }
        if (crossings.length !== events.length)
          throw Error("Missed or extra contact " + mode + " " + crossings);
        const delayFrames = crossings.map((x, i) => x - events[i]);
        if (protectedPose && delayFrames.some(Boolean))
          throw Error("Late contact");
        runs.push({
          mode,
          crossings,
          delayFrames,
          approaches,
          entrySteps: windows.map(([i]) => Math.abs(y[i] - y[i - 1])),
          peakApproachSteps: windows.map(([i]) =>
            Math.max(
              ...Array.from({ length: 13 }, (_, j) =>
                Math.abs(y[i - j] - y[i - j - 1]),
              ),
            ),
          ),
          samples,
          contacts,
          uploads,
          y,
        });
      }
      if (moving && new Set(targetY).size < 5)
        throw Error("Target did not move");
      const lead = runs.find((r) => r.mode === "lead"),
        hard = runs.find((r) => r.mode === "contact");
      if (
        !lead.approaches ||
        lead.contacts !== hard.contacts ||
        lead.samples >= runs[0].samples ||
        Math.max(...lead.peakApproachSteps) >=
          Math.max(...hard.peakApproachSteps)
      )
        throw Error(
          "Approach did not reduce peak motion within the sample budget",
        );
      return {
        backend,
        browser: navigator.userAgent,
        hz: 60,
        scenario,
        targetY,
        line: moving ? null : line,
        windows,
        runs,
      };
    },
    { backend, scenario },
  );
  report.source = hash(source);
  report.marker = hash(bytes);
  report.viewer = hash(await readFile(join(dist, "game_viewer_bg.wasm")));
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(
    report.windows,
    report.runs.map(({ mode, delayFrames, samples, uploads }) => ({
      mode,
      delayFrames,
      samples,
      uploads,
    })),
  );
} finally {
  await browser?.close();
  site.server.close();
  site.server.closeAllConnections();
}
