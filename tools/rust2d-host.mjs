import {makeRenderer} from "./selected-renderer.mjs";
const WASM_B64 = __RUST2D_WASM_B64__;
const HOST = __RUST2D_HOST__;
const VW = HOST.width;
const VH = HOST.height;
const ATLAS_W = HOST.atlasWidth;
const ATLAS_H = HOST.atlasHeight;
const ATLAS_BYTES = ATLAS_W * ATLAS_H * 4;
const KEYS = HOST.keys;
const STORAGE_KEY = HOST.id;

function decodeWasm(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function screenFromClient(canvas, clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const x = ((clientX - r.left) / r.width) * VW;
  const y = ((clientY - r.top) / r.height) * VH;
  return { x, y };
}

function bytesToB64(bytes) {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function start() {
  const gameCanvas = document.getElementById("game");
  if (!gameCanvas) throw Error("Missing #game canvas");

  const helpEl = document.getElementById("help");
  if (helpEl) helpEl.textContent = HOST.help;

  const atlas = document.createElement("canvas");
  atlas.width = ATLAS_W;
  atlas.height = ATLAS_H;

  const { instance } = await WebAssembly.instantiate(decodeWasm(WASM_B64), {});
  const ex = instance.exports;
  const need = [
    "memory",
    "init",
    "input",
    "action_at",
    "tick",
    "render",
    "count",
    "palette",
    "hash",
    "mode",
    "sound",
    "save",
    "save_len",
    "load_ptr",
    "load",
  ];
  for (const name of need) {
    if (typeof ex[name] !== "function" && name !== "memory") throw Error("WASM export missing: " + name);
  }
  if (!ex.memory) throw Error("WASM export missing: memory");

  let mem = ex.memory;

  function syncMem() {
    mem = ex.memory;
  }

  function u8() {
    return new Uint8Array(mem.buffer);
  }

  function paintAtlas() {
    syncMem();
    const ptr = ex.palette() >>> 0;
    const src = u8().subarray(ptr, ptr + ATLAS_BYTES);
    const img = atlas.getContext("2d").createImageData(ATLAS_W, ATLAS_H);
    img.data.set(src);
    atlas.getContext("2d").putImageData(img, 0, 0);
  }

  function playHz(hz) {
    if (!(hz > 0)) return;
    const ctx = start.audioCtx || (start.audioCtx = new AudioContext());
    if (ctx.state === "suspended") void ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = hz;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(ctx.destination);
    const t = ctx.currentTime;
    osc.start(t);
    osc.stop(t + 0.07);
  }

  function drainSound() {
    syncMem();
    playHz(ex.sound() >>> 0);
  }

  function drawFrame() {
    syncMem();
    const ptr = ex.render() >>> 0;
    syncMem();
    const count = ex.count() >>> 0;
    const data = new Float32Array(mem.buffer, ptr, count * 9);
    renderer.draw({ data, count });
  }

  function persist() {
    syncMem();
    const ptr = ex.save() >>> 0;
    syncMem();
    const len = ex.save_len() >>> 0;
    if (len > 0) {
      const slice = u8().slice(ptr, ptr + len);
      try { localStorage.setItem(STORAGE_KEY, bytesToB64(slice)) } catch {}
    }
  }

  function restore() {
    const b64 = localStorage.getItem(STORAGE_KEY);
    if (!b64) return;
    const bytes = b64ToBytes(b64);
    if (!bytes.length || bytes.length > 65536) return;
    syncMem();
    const ptr = ex.load_ptr() >>> 0;
    u8().set(bytes, ptr);
    if (ex.load(bytes.length) !== 1) return;
    syncMem();
  }

  let raf = 0;
  let disposed = false;
  let acc = 0;
  let last = performance.now();

  function stepFixed(now) {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (!document.hidden) {
      acc += dt;
      while (acc >= 1 / 60) {
        syncMem();
        ex.tick();
        syncMem();
        drainSound();
        acc -= 1 / 60;
      }
    }
    drawFrame();
    if (!disposed) raf = requestAnimationFrame(stepFixed);
  }

  function idleRedraw() {
    drainSound();
    drawFrame();
    persist();
  }

  function syncLoop() {
    const m = ex.mode() >>> 0;
    if (disposed) return;
    if (m === 1 && !raf) {
      last = performance.now();
      raf = requestAnimationFrame(stepFixed);
    } else if (m !== 1 && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  function dispatch(action) {
    syncMem();
    ex.input(action >>> 0);
    syncMem();
    drainSound();
    syncLoop();
    if ((ex.mode() >>> 0) !== 1) idleRedraw(); else persist();
  }

  syncMem();
  ex.init(0);
  syncMem();
  try { restore() } catch {}
  paintAtlas();
  const renderer = await makeRenderer(gameCanvas,atlas);
  drawFrame();

  syncLoop();

  function onPointer(ev) {
    if (disposed) return;
    const pt = screenFromClient(gameCanvas, ev.clientX, ev.clientY);
    if (!pt) return;
    const action = ex.action_at(pt.x, pt.y);
    if (action < 0) return;
    ev.preventDefault();
    dispatch(action);
  }

  function onKey(ev) {
    if (disposed || ev.repeat) return;
    if (!Object.prototype.hasOwnProperty.call(KEYS, ev.code)) return;
    ev.preventDefault();
    dispatch(KEYS[ev.code] >>> 0);
  }

  function visibility() {
    last=performance.now();
    acc=0;
    if(document.hidden) persist()
  }
  document.addEventListener("visibilitychange",visibility)
  window.addEventListener("pagehide",persist)
  gameCanvas.addEventListener("pointerdown", onPointer);
  window.addEventListener("keydown", onKey);

  globalThis.game = {
    state() {
      syncMem();
      return { hash: ex.hash() >>> 0, mode: ex.mode() >>> 0 };
    },
    input(action) {
      if (disposed) return;
      dispatch(action >>> 0);
    },
    restart() {
      if (disposed) return;
      if (!Object.prototype.hasOwnProperty.call(KEYS, "KeyR")) return;
      dispatch(KEYS.KeyR >>> 0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      document.removeEventListener("visibilitychange",visibility)
      window.removeEventListener("pagehide",persist)
      gameCanvas.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
      renderer.dispose();
      const ctx = start.audioCtx;
      if (ctx) void ctx.close();
      start.audioCtx = null;
      delete globalThis.game;
    },
  };
}

start().catch((e) => {
  console.error(e);
  const helpEl = document.getElementById("help");
  if (helpEl) helpEl.textContent = String(e?.message || e);
});
