import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { atomicWrite, projectPath } from "./files.mjs";

const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const pretty = (v) => escape(JSON.stringify(v, null, 2));
const key = (f) => f.index + "/" + f.tick;

export async function compareRoutes(root, { before, after, changes = [] }) {
  if (!Array.isArray(changes)) throw Error("Expected a list of changes");
  const read = async (path) => readFile(await projectPath(root, path));
  async function load(path) {
    if (
      typeof path !== "string" ||
      !/^captures\/route-[\w-]+\/report\.json$/.test(path)
    )
      throw Error("Expected a game_route report under captures/");
    const dir = path.slice(0, -"report.json".length);
    const report = JSON.parse(await read(path));
    if (
      typeof report.passed !== "boolean" ||
      !Array.isArray(report.frames) ||
      report.replay !== dir + "steps.json"
    )
      throw Error("Invalid route report");
    const frames = new Map();
    for (const frame of report.frames) {
      if (
        !Number.isInteger(frame.index) ||
        !Number.isInteger(frame.tick) ||
        frames.has(key(frame)) ||
        !/^\d+\.png$/.test(frame.path?.slice(dir.length)) ||
        !frame.path.startsWith(dir)
      )
        throw Error("Invalid route frame");
      frames.set(key(frame), frame);
    }
    return { report, frames, steps: JSON.parse(await read(report.replay)) };
  }
  const a = await load(before),
    b = await load(after);
  const sameSteps = isDeepStrictEqual(a.steps, b.steps);
  const keys = [...new Set([...a.frames.keys(), ...b.frames.keys()])].sort(
    (x, y) => x.localeCompare(y, "en", { numeric: true }),
  );
  if (!keys.length) throw Error("No captured frames");
  const status = ({ report: r }, label) =>
    `<section><h2>${label} · ${r.passed ? "Passed" : "Failed"}</h2><p>${escape(r.environment?.backend ?? "")} · tick ${escape(r.tick)}</p>${r.failure ? "<pre>" + pretty(r.failure) + "</pre>" : ""}</section>`;
  async function image(frame, label) {
    if (!frame) return "<p>" + label + " · No capture</p>";
    const bytes = await read(frame.path);
    if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
      throw Error("Expected PNG");
    return `<figure><img alt="${label}" src="data:image/png;base64,${bytes.toString("base64")}"><figcaption>${label}</figcaption></figure>`;
  }
  let rows = "",
    paired = 0;
  for (const k of keys) {
    const left = a.frames.get(k),
      right = b.frames.get(k),
      f = left ?? right;
    if (left && right) paired++;
    rows += `<h2>Step ${f.index + 1} · tick ${f.tick}</h2><div>${await image(left, "Before")}${await image(right, "After")}</div>`;
  }
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Route comparison</title><style>
 body{max-width:1200px;margin:auto;padding:3vw;font:16px/1.5 system-ui;color:#172636;background:#f5f7fa}
 div{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
 figure{margin:0}img{width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:1em}
 @media(max-width:650px){div{grid-template-columns:1fr}}
 </style><h1>Route comparison</h1><p>${sameSteps ? "Same replay steps" : "Warning · Replay steps differ"} · ${paired} of ${keys.length} captures paired by step and tick</p>
 <div>${status(a, "Before")}${status(b, "After")}</div>${rows}
 ${a.report.distances||b.report.distances?"<h2>Measured distances (m)</h2><div>"+[a,b].map(x=>"<pre>"+pretty(x.report.distances??[])+"</pre>").join("")+"</div>":""}
 <h2>Supplied changes</h2>${changes.length ? "<pre>" + pretty(changes) + "</pre>" : "<p>No change list supplied</p>"}
 <details><summary>Replay inputs and revisions</summary><pre>${pretty([a, b].map((x) => ({ revision: x.report.revision, options: { ...x.report.options, trace: Boolean(x.report.options?.trace) }, steps: x.steps })))}</pre></details></html>`;
  const path = "captures/comparison-" + randomUUID() + ".html";
  await atomicWrite(await projectPath(root, path), html);
  return {
    path,
    sameSteps,
    paired,
    unpaired: keys.length - paired,
    beforePassed: a.report.passed,
    afterPassed: b.report.passed,
  };
}
