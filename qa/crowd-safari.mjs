// Use an already configured local safaridriver. Save each completed tier
// separately so a locked screen or a tab reload cannot erase earlier data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, link, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { populations, policies } from "./crowd-runner.mjs";

const [url, out, port = "4444", backend = "webgl2", mode] =
  process.argv.slice(2);
if (
  (mode && mode !== "--resume") ||
  !out ||
  !/^https?:$/.test(new URL(url).protocol) ||
  !/^\d+$/.test(port) ||
  !["webgl2", "webgpu"].includes(backend)
)
  throw Error(
    "Pass device-accessible kit URL, new results directory, local driver port and backend",
  );
async function request(path, data, method = "POST") {
  const response = await fetch("http://127.0.0.1:" + port + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(90000),
  });
  const { value } = await response.json();
  if (!response.ok) throw Error(value?.message || "WebDriver request failed");
  return value;
}
const wait = Number(process.env.IOS_UNLOCK_WAIT_SECONDS ?? 0);
if (!Number.isFinite(wait) || wait < 0 || wait > 3600)
  throw Error("Invalid iOS unlock wait");
const until = Date.now() + wait * 1000;
let session;
while (!session) {
  try {
    session = await request("/session", {
      capabilities: {
        alwaysMatch: { browserName: "Safari", platformName: "iOS" },
      },
    });
  } catch (error) {
    if (!/device is locked/i.test(error.message) || Date.now() >= until)
      throw error;
    await sleep(3000);
  }
}
const base = "/session/" + session.sessionId;
const js = (script, ...args) =>
  request(base + "/execute/sync", { script, args });
try {
  await request(base + "/url", { url });
  if (!(await js("return typeof window.readCrowdReport==='function'")))
    throw Error("Expected the crowd device kit");
  const identity = await request(base + "/execute/async", {
    script: `
   const done=arguments[arguments.length-1];
   fetch("/inputs.json",{cache:"no-store"}).then(r=>r.json()).then(inputs=>done({
     inputs,browser:navigator.userAgent,devicePixelRatio
   }),()=>done(null));
 `,
    args: [],
  });
  if (!identity?.inputs?.["pkg/game_viewer_bg.wasm"])
    throw Error("Missing kit identity");
  await mkdir(out, { recursive: mode === "--resume" });
  for (const count of populations)
    for (const policy of policies)
      for (const model of ["whole", "split"]) {
        const file = join(
          out,
          [backend, model, count, policy].join("-") + ".json",
        );
        const validate = (report) => {
          const sample = report.raw?.[0];
          if (
            report.error ||
            report.backend !== backend ||
            report.policy !== policy ||
            report.split !== (model === "split") ||
            report.smoothing !== false ||
            report.raw?.length !== 1 ||
            sample.count !== count ||
            sample.hidden ||
            sample.backend !==
              (backend === "webgl2" ? "Gl" : "BrowserWebGpu") ||
            !Number.isFinite(sample.interval?.p95)
          )
            throw Error(
              report.error || "Incomplete or mismatched device report: " + file,
            );
          assert.deepEqual(
            {
              inputs: report.inputs,
              browser: sample.browser,
              devicePixelRatio: sample.devicePixelRatio,
            },
            identity,
          );
        };
        if (mode === "--resume") {
          const saved = await readFile(file, "utf8").catch((e) => {
            if (e.code !== "ENOENT") throw e;
            return null;
          });
          if (saved !== null) {
            validate(JSON.parse(saved));
            continue;
          }
        }
        await js(
          `
     document.getElementById("smooth").checked=false;
     for(const [id,v] of Object.entries(arguments[0])){
       const el=document.getElementById(id);el.value=v;
       if(el.value!==String(v))throw Error("Unavailable option "+id);
     }
     document.querySelector("form").requestSubmit();
   `,
          { backend, policy, model, tier: count },
        );
        const deadline = Date.now() + 180000;
        while (
          !(await js("return !document.getElementById('save').disabled"))
        ) {
          if (Date.now() > deadline) throw Error("Tier timed out");
          await sleep(1000);
        }
        const report = JSON.parse(
          await js("return JSON.stringify(window.readCrowdReport())"),
        );
        validate(report);
        const temp = file + "." + randomUUID() + ".tmp";
        await writeFile(temp, JSON.stringify(report) + "\n", { flag: "wx" });
        try {
          await link(temp, file);
        } finally {
          await unlink(temp);
        }
        console.log(
          model,
          count,
          policy,
          report.raw[0].visibility.visible,
          report.raw[0].interval.p95,
        );
      }
} finally {
  await request(base, undefined, "DELETE");
}
