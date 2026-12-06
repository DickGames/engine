import { chromium } from "playwright-core";
import { join } from "node:path";
import { exists } from "./files.mjs";
import { serve } from "./project.mjs";

export function normalizeInput(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected an action object");
  const result = {};
  for (const key of ["x", "z"]) {
    const n = value[key] ?? 0;
    if (!Number.isFinite(n) || n < -1 || n > 1)
      throw Error(key + " must be between -1 and 1");
    result[key] = n;
  }
  for (const key of ["interact", "restart"]) {
    if (value[key] !== undefined && typeof value[key] !== "boolean")
      throw Error(key + " must be boolean");
    result[key] = value[key] ?? false;
  }
  if (value.commands !== undefined) {
    if (!Array.isArray(value.commands) || value.commands.length > 64 ||
        !value.commands.every(cmd => typeof cmd === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(cmd)))
      throw Error("commands must be a list of up to 64 valid UI command names");
    result.commands = value.commands.slice();
  }
  return result;
}

export async function preview(
  project,
  { renderer = "auto", width = 960, height = 540, trace = false } = {},
) {
  if (!["auto", "webgl2","webgpu"].includes(renderer)) throw Error("Unknown renderer");
  for (const size of [width, height])
    if (!Number.isInteger(size) || size < 1 || size > 4096)
      throw Error("Invalid viewport");
  const server = await serve(join(project, "dist"));
  let browser;
  try {
    const candidates = [
      process.env.CHROME_PATH,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      chromium.executablePath(),
    ].filter(Boolean);
    let executablePath;
    for (const c of candidates)
      if (await exists(c)) {
        executablePath = c;
        break;
      }
    if (!executablePath) throw Error("Set CHROME_PATH to Chrome or Chromium");
    browser = await chromium.launch({
      executablePath,
      headless: true,
      ignoreDefaultArgs: ["--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const errors = [];
    let failStart;
    const startupFailure = new Promise((_, reject) => {
      failStart = reject;
    });
    function report(msg) {
      errors.push(msg);
      if (failStart) {
        failStart(Error(msg));
        failStart = undefined;
      }
    }
    page.on("console", (item) => {
      if (
        item.type() === "error" &&
        !item.text().startsWith("Failed to load resource")
      )
        report(item.text());
    });
    page.on("pageerror", (e) => report(e.message));
    await Promise.race([
      startupFailure,
      (async () => {
        await page.goto(server.url + "/?paused&renderer=" + renderer + (trace ? "&trace=1" : ""));
        await page.waitForFunction(
          () => window.engine || window.engineError,
          {},
          { timeout: 40000 },
        );
      })(),
    ]);
    failStart = undefined;
    const failure = await page.evaluate(() => window.engineError);
    if (failure) throw Error(failure);
    if(renderer==="webgpu"){
      const backend=await page.evaluate(()=>window.engine.backend());
      if(backend!=="BrowserWebGpu")throw Error("Requested WebGPU but received "+backend);
    }
    let input = normalizeInput();
    return {
      page,
      url: server.url,
      memory: () => page.evaluate(() => window.engine.traceReport?.(true) ?? null),
      traceReport: () => page.evaluate(() => window.engine.traceReport?.() ?? null),
      setPosePoints: points=>page.evaluate(p=>window.engine.setPosePoints(p),points),
      posePoints: ()=>page.evaluate(()=>window.engine.posePoints()),
      characterOnFloor: actor=>page.evaluate(id=>window.engine.characterOnFloor?.(id)??null,actor),
      physicsRecording: enabled=>page.evaluate(enabled=>window.engine.setPhysicsDebug(enabled),enabled),
      actorSweeps: actor=>page.evaluate(actor=>{
        const hits=window.engine.physicsDebug()?.sweeps?.filter(hit=>hit.a===actor)??[];
        return {count:hits.length,hits:hits.slice(0,16)};
      },actor),
      async state() {
        return page.evaluate(() => ({
          backend: window.engine.backend(),
          frame: window.engine.state(),
          stats: window.engine.stats?.(),
        }));
      },
      inspectCamera: camera=>page.evaluate(camera=>window.engine.inspectCamera(camera),camera),
      changeDistrict: id => page.evaluate(id=>window.engine.changeDistrict(id),id),
      environment: () => page.evaluate(()=>({
        backend:window.engine.backend(),browser:navigator.userAgent,
        width:innerWidth,height:innerHeight,pixelRatio:devicePixelRatio,
        canvas:[document.querySelector("canvas").width,document.querySelector("canvas").height],
      })),
      async changeScene(path) {
        if (
          path !== "scene.json" &&
          !/^scenes\/[\w-]+(?:\/[\w-]+)*\.json$/.test(path)
        )
          throw Error("Expected a project scene path");
        return page.evaluate(
          (path) =>
            window.engine.changeScene(new URL(path, location.origin).href),
          path,
        );
      },
      input(value) {
        input = normalizeInput(value);
        return input;
      },
      stepActor(actor) { return this.step(1,actor); },
      async step(ticks = 1, actor) {
        if (!Number.isInteger(ticks) || ticks < 1 || ticks > 3600)
          throw Error("ticks must be 1..3600");
        // Edge actions should fire on the first tick of a batch only.
        const frame = await page.evaluate(
          async ({ ticks, input, actor }) => {
            const { commands = [], ...controls } = input;
            for (const name of commands) window.engine.command(name);
            for (let i = 0; i < ticks; i++) {
              await window.engine.step(
                1 / 60,
                i === 0 ? controls : { ...controls, interact: false, restart: false },
              );
            }
            const state=window.engine.state();
            if(actor){
              const entity=state.entities.find(e=>e.id===actor);
              return {entities:entity?[{id:actor,position:entity.position}]:[]};
            }
            return state;
          },
          { ticks, input, actor },
        );
        input = { ...input, interact: false, restart: false };
        delete input.commands;
        return frame;
      },
      async capture(includeUI=true) {
        // Screenshot-only CSS keeps the game paused and simulation state intact.
        return page.screenshot({type:"png",style:includeUI ? undefined :
          "body * { visibility:hidden !important } body canvas { visibility:visible !important }"});
      },
      errors,
      async stop() {
        try {
          await browser.close();
        } finally {
          await server.stop();
        }
      },
    };
  } catch (e) {
    try {
      await browser?.close();
    } finally {
      await server.stop();
    }
    throw e;
  }
}
