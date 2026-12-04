import { createAdaptiveProfile } from "./adaptive-profile.mjs";
import { createDiagnostics } from "./diagnostics.js";
import { decode } from "./msgpack/decode.mjs";
import initViewer, { Viewer } from "./game_viewer.js";
import { openSaveSlots, relativeScene, sceneFromSave } from "./save-slots.js";
import { createPlayerInput } from "./input-bindings.mjs";
import { createPlayerAudio } from "./player-audio.mjs";
import { attachPlayerUI } from "./player-ui.js";

export async function startGame(canvas, sceneURL, options = {}) {
  function checkedLodMode(mode) {
    if (mode !== "auto" && mode !== "full") throw Error("Expected LOD mode auto or full");
    return mode;
  }
  let lodMode = checkedLodMode(options.lodMode ?? "auto");
  let sceneAddress = new URL(sceneURL, document.baseURI);
  const gameRoot = new URL("./", sceneAddress);
  const saveKey = options.saveKey || sceneAddress.pathname;
  const slots = openSaveSlots(saveKey, () => options.saveStorage || window.localStorage);
  const gameAddress = new URL(options.gameURL || "./game.js", import.meta.url);
  const checked = async (url) => {
    const response = await fetch(url);
    if (!response.ok)
      throw new Error("Could not load " + url + " (" + response.status + ")");
    return response;
  };
  const [source, gameModule] = await Promise.all([
    checked(sceneAddress).then((r) => r.text()),
    import(gameAddress),
    initViewer(),
  ]);
  await gameModule.default();
  let game = new gameModule.Game(source);
  let profile, viewer,
    ui,
    observer,
    raf = 0,
    stopped = false,
    frame;
  let debugEnabled = options.physicsDebug === true;
  let debugTick = -1, debugPacket, debugPanel;
  let lastInterpolate = false;
  function showPhysicsPairs(snapshot) {
    if (!debugPanel) {
      debugPanel = document.createElement("pre");
      debugPanel.setAttribute("aria-label", "Physics debugger");
      debugPanel.style.cssText = "position:absolute;left:.5rem;top:3.5rem;z-index:3;pointer-events:none;margin:0;padding:.5rem;color:white;background:#101820df;font:12px/1.4 monospace;max-width:95%;overflow:hidden";
      canvas.parentElement.append(debugPanel);
    }
    const lines = [
      "Physics · tick " + frame.tick + " · " + snapshot.colliders.length + " shapes",
      "Green: solid · Cyan/blue: sensor/overlap",
      "Red: contact · Yellow: normal · Magenta: sweep"
    ];
    for (const [kind,pairs] of [["Sweep",snapshot.sweeps],["Pair",snapshot.contacts]]) {
      for (const pair of pairs.slice(0, 6)) {
        lines.push((pair.sensor ? "Sensor" : kind) + "  " + pair.a + " / " + pair.b);
      }
      if (pairs.length > 6) lines.push("… " + (pairs.length - 6) + " more");
    }
    debugPanel.textContent = lines.join("\n");
  }

  function setPhysicsDebug(enabled) {
    if (typeof enabled !== "boolean") throw TypeError("Expected a boolean");
    if (stopped || changing) throw Error("Physics debugger unavailable during scene change or after dispose");
    if (enabled === debugEnabled) return;
    debugEnabled = enabled;
    game.set_physics_debug_enabled(enabled);
    debugTick = -1;
    debugPacket = undefined;
    if (!enabled) {
      viewer.set_physics_debug(new Uint8Array());
      debugPanel?.remove();
      debugPanel = undefined;
    }
    synchronize(game, lastInterpolate, false);
    present();
  }

  let sequence = 0, lastPacketBytes = 0, lastUpdates = 0, lastPoses = 0;
  // Last completed step/capture. No clock reads or profiling allocations in ordinary games.
  const frameCpu = options.profileFrames === true
    ? { simulation: 0, deltaEncode: 0, deltaApply: 0, present: 0, ui: 0 }
    : null;
  const appliedAssets = new Map();
  let paused = !!options.paused,
    previous = null;
  const input = createPlayerInput(saveKey, () => options.saveStorage || window.localStorage);
  const { action } = input;
  const audio = createPlayerAudio(gameRoot, saveKey, () => options.saveStorage || window.localStorage);
  const loaded = new Map(),
    events = new AbortController();
  function pause(value = true) {
    paused = value;
    profile?.pause();
    ui?.setPaused?.(value);
    previous = null;
    input.clear();
  }
  function key(event, value) {
    const path = event.composedPath();
    const editing = path.some(el => el.isContentEditable || el.matches?.("input,textarea,select"));
    const buttonActivation = ["Space", "Enter"].includes(event.code) && path.some(el => el.matches?.("button"));
    if (event.code === "F3" && !editing) {
      event.preventDefault();
      if (value && !event.repeat && !changing) setPhysicsDebug(!debugEnabled);
      return;
    }
    if (!value) {
      input.key(event.code, false);
    } else if (!paused && !editing && !buttonActivation && input.key(event.code, true)) {
      event.preventDefault();
    }
  }
  const maxAssetBytes = options.maxAssetBytes || 16 * 1024 * 1024;
  let generation = 0,
    changing = false,
    loadQueue = Promise.resolve();
  const installed = new Set(),
    requests = new Map(),
    failed = new Set(),
    pinned = new Set();
  let selections = new Map(),
    assetInstalls = 0,
    assetEvictions = 0,
    lowInstances = 0;
  let decodedHighWater = 0;
  async function ensureAsset(path, address = sceneAddress) {
    if (stopped) throw Error("Game is closed");
    const href = new URL(path, address).href;
    if (!loaded.has(href)) {
      const controller = new AbortController();
      requests.set(href, controller);
      const task = loadQueue.then(async () => {
        if (controller.signal.aborted) return;
        const response = await fetch(href, { signal: controller.signal });
        if (!response.ok)
          throw Error("Asset " + path + " (" + response.status + ")");
        if (Number(response.headers.get("Content-Length")) > maxAssetBytes) {
          await response.body.cancel();
          throw Error("Asset exceeds byte budget: " + path);
        }
        const chunks = [];
        let length = 0;
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > maxAssetBytes) {
            await reader.cancel();
            throw Error("Asset exceeds byte budget: " + path);
          }
          chunks.push(value);
        }
        const data = new Uint8Array(length);
        let at = 0;
        for (const bytes of chunks) {
          data.set(bytes, at);
          at += bytes.length;
        }
        chunks.length = 0;
        if (!stopped && loaded.get(href) === task) {
          viewer.install_glb(href, data);
          assetInstalls++;
          installed.add(href);
          decodedHighWater = Math.max(decodedHighWater, length);
        }
      });
      loadQueue = task.catch(() => {});
      loaded.set(href, task);
      task.then(
        () => {
          if (requests.get(href) === controller) requests.delete(href);
        },
        () => {
          if (loaded.get(href) === task) loaded.delete(href);
          if (requests.get(href) === controller) requests.delete(href);
        },
      );
    }
    return loaded.get(href);
  }
  function loadAsset(path) {
    const href = new URL(path, sceneAddress).href;
    pinned.add(href);
    return ensureAsset(href).catch((error) => {
      pinned.delete(href);
      throw error;
    });
  }
  function selection(entity, camera, address, states) {
    let state = states.get(entity.id);
    if (
      !state ||
      state.base !== entity.asset ||
      state.alternate !== entity.lod?.asset
    ) {
      state = {
        base: entity.asset,
        alternate: entity.lod?.asset,
        far: undefined,
        rendered: null,
        baseURL: new URL(entity.asset, address).href,
        lowURL: entity.lod ? new URL(entity.lod.asset, address).href : null,
      };
      states.set(entity.id, state);
    }
    if (entity.lod) {
      const eye = camera.eye;
      const [x, y, z] = entity.position,
        d = entity.lod.screen ? 1 : entity.lod.distance,
        h = entity.lod.hysteresis ?? 0.1;
      let range2 = (x - eye[0]) ** 2 + (y - eye[1]) ** 2 + (z - eye[2]) ** 2;
      if (entity.lod.screen) {
        const { pixels, diameter } = entity.lod.screen;
        const axis = camera.target.map((v, i) => v - eye[i]);
        const length = Math.hypot(...axis);
        const depth = length ? axis.reduce((sum, v, i) => sum + (entity.position[i] - eye[i]) * v / length, 0) : eye[2] - z;
        const span = camera.ortho_height
          ? Math.max(camera.ortho_height, (camera.ortho_min_width || 0) * canvas.height / canvas.width)
          : 2 * Math.max(.03, depth) * Math.tan(Math.min(160, Math.max(5, camera.fov)) * Math.PI / 360);
        const worldDiameter = diameter * Math.max(...entity.scale.map(Math.abs));
        range2 = (pixels * span / (canvas.height * worldDiameter)) ** 2;
      }
      if (state.far === undefined) state.far = range2 > d * d;
      else if (state.far && range2 < (d * (1 - h)) ** 2) state.far = false;
      else if (!state.far && range2 > (d * (1 + h)) ** 2) state.far = true;
    }
    state.desired = lodMode === "auto" && state.far ? state.lowURL : state.baseURL;
    return state;
  }
  function fallback(state) {
    return state.desired === state.lowURL ? state.baseURL : state.lowURL;
  }
  const preload = async (frame, address, states) => {
    // Only the initial visible variant is required. Asset uploads are serialized.
    const refs = new Set();
    for (const entity of frame.entities) {
      if (!entity.visible || !entity.asset) continue;
      const state = selection(entity, frame.camera, address, states);
      refs.add(state.desired);
      try {
        await ensureAsset(state.desired);
        failed.delete(state.desired);
      } catch (error) {
        const alternate = fallback(state);
        if (!alternate || stopped) throw error;
        failed.add(state.desired);
        console.warn(
          "LOD transfer failed; using the other tier",
          error.message,
        );
        refs.add(alternate);
        await ensureAsset(alternate);
      }
    }
    return refs;
  };
  const evictExcept = (keep) => {
    for (const href of failed) if (!keep.has(href)) failed.delete(href);
    for (const href of loaded.keys()) {
      if (keep.has(href)) continue;
      requests.get(href)?.abort();
      requests.delete(href);
      if (installed.delete(href)) {
        viewer.unload_glb(href);
        assetEvictions++;
      }
      loaded.delete(href);
    }
  };
  function save(slot = "quick") {
    if (changing || stopped) throw Error("Game save unavailable");
    const text = game.save_json(saveKey, relativeScene(sceneAddress, gameRoot));
    slots.write(slot, text);
  }
  async function load(slot = "quick") {
    const text = slots.read(slot);
    return installScene(sceneFromSave(text, saveKey, gameRoot), text);
  }
  function changeScene(path) {
    return installScene(new URL(path, sceneAddress));
  }
  async function installScene(nextURL, saved) {
    if (changing || stopped) throw Error("Scene change unavailable");
    changing = true;
    const serial = ++generation;
    let nextGame;
    const before = new Set(loaded.keys());
    try {
      const nextSource = await (await checked(nextURL)).text();
      nextGame = saved === undefined ? new gameModule.Game(nextSource)
        : gameModule.Game.fromSave(nextSource, saveKey, saved);
      const nextSelections = new Map();
      const candidateBytes = nextGame.frame_bytes(false);
      const candidateFrame = decode(candidateBytes);
      const refs = await preload(
        candidateFrame,
        nextURL,
        nextSelections,
      );
      if (stopped || serial !== generation)
        throw Error("Scene change cancelled");
      // Submit the candidate surface before releasing the live runtime or its models.
      const oldFrame = frame, oldAddress = sceneAddress, oldSelections = selections;
      frame = candidateFrame;
      sceneAddress = nextURL;
      selections = nextSelections;
      try {
        synchronize(nextGame, false, true);
        present();
      } catch (error) {
        frame = oldFrame;
        sceneAddress = oldAddress;
        selections = oldSelections;
        synchronize(game, false, true);
        present();
        throw error;
      }
      audio.stop();
      game.free();
      game = nextGame;
      nextGame = null;
      pinned.clear();
      evictExcept(refs);
      previous = null;
      input.clear();
    } catch (e) {
      if (!stopped) evictExcept(before);
      throw e;
    } finally {
      nextGame?.free();
      changing = false;
      profile?.pause();
    }
    audio.update(frame);
    ui?.update(frame);
    options.onFrame?.(structuredClone(frame));
    return structuredClone(frame);
  }
  function synchronize(source, interpolate, reset) {
    const encodeStart = frameCpu && performance.now();
    if (reset && debugEnabled) source.set_physics_debug_enabled(true);
    lastInterpolate = interpolate;
    const packet = source.frame_delta(interpolate && !debugEnabled, reset);
    const applyStart = frameCpu && performance.now();
    if (frameCpu) frameCpu.deltaEncode = applyStart - encodeStart;
    const delta = decode(packet);
    if (!delta.reset && delta.sequence !== sequence + 1) {
      return synchronize(source, interpolate, true);
    }
    try {
      viewer.apply_delta(packet);
    } catch (error) {
      if (!delta.reset) return synchronize(source, interpolate, true);
      throw error;
    }
    let entities = frame?.entities ?? [];
    if (delta.order) {
      const previous = delta.reset ? new Map() : new Map(entities.map(e => [e.id, e]));
      entities = delta.order.map(id => previous.get(id));
      appliedAssets.clear();
    } else if (delta.updates.length || delta.poses.length) {
      entities = entities.slice();
    }
    for (const [index, entity] of delta.updates) {
      entities[index] = entity;
      appliedAssets.delete(index);
    }
    for (const [index, position, rotation, scale] of delta.poses) {
      entities[index] = { ...entities[index], position, rotation, scale };
    }
    const {version, tick, camera, lighting, hud, game_events} = delta;
    frame = {version, tick, camera, lighting, hud, game_events, entities};
    if (debugEnabled && (delta.reset || tick !== debugTick)) {
      const bytes = source.physics_debug_bytes();
      viewer.set_physics_debug(bytes);
      showPhysicsPairs(decode(bytes));
      debugPacket = bytes;
      debugTick = tick;
    }
    sequence = delta.sequence;
    lastPacketBytes = packet.byteLength;
    lastUpdates = delta.updates.length;
    lastPoses = delta.poses.length;
    if (frameCpu) frameCpu.deltaApply = performance.now() - applyStart;
  }
  function draw(interpolate = false, simulationMs = 0) {
    if (frameCpu) frameCpu.simulation = simulationMs;
    synchronize(game, interpolate, false);
    const presentStart = frameCpu && performance.now();
    present();
    const uiStart = frameCpu && performance.now();
    if (frameCpu) frameCpu.present = uiStart - presentStart;
    audio.update(frame);
    ui?.update(frame);
    options.onFrame?.(structuredClone(frame));
    if (frameCpu) frameCpu.ui = performance.now() - uiStart;
    return frame;
  }
  function present() {
    lowInstances = 0;
    if (!frame.entities.some((e) => e.asset)) {
      selections.clear();
      if (!changing) evictExcept(pinned);
      viewer.render_current([], [], (frame.tick || 0) / 60);
      return;
    }
    const keep = new Set(pinned),
      visible = new Set();
    const indices = [], assets = [];
    frame.entities.forEach((entity, index) => {
      if (!entity.asset || !entity.visible) return;
      visible.add(entity.id);
      const state = selection(
        entity,
        frame.camera,
        sceneAddress,
        selections,
      );
      keep.add(state.desired);
      const href = failed.has(state.desired)
        ? fallback(state) || state.desired
        : state.desired;
      keep.add(href);
      if (installed.has(href)) state.rendered = href;
      else if (!loaded.has(href) && !failed.has(href) && !changing) {
        // Continue drawing the previous tier during transfer. Repaint paused games on readiness.
        const serial = generation;
        void ensureAsset(href).then(
          () => {
            if (
              !stopped &&
              !changing &&
              serial === generation &&
              installed.has(href)
            )
              present();
          },
          (error) => {
            if (
              !stopped &&
              serial === generation &&
              error?.name !== "AbortError"
            ) {
              failed.add(href);
              if (
                !state.lowURL ||
                (failed.has(state.baseURL) && failed.has(state.lowURL))
              )
                window.engineError = error.message;
              else
                console.warn(
                  "LOD transfer failed; using the other tier",
                  error.message,
                );
              present();
            }
          },
        );
      }
      const active = state.rendered;
      if (active) keep.add(active);
      if (active && active === state.lowURL) lowInstances++;
      const replacement = active || "";
      if (appliedAssets.get(index) !== replacement) {
        indices.push(index);
        assets.push(replacement);
      }
    });
    for (const id of selections.keys())
      if (!visible.has(id)) selections.delete(id);
    if (!changing) evictExcept(keep);
    viewer.render_current(
      indices, assets,
      (frame.tick || 0) / 60,
    );
    indices.forEach((index, i) => appliedAssets.set(index, assets[i]));
  }
  function step(dt, input = {}, interpolate = false) {
    if (stopped) throw new Error("Game is closed");
    if (changing) return frame;
    const simulationStart = frameCpu && performance.now();
    game.step_input(dt, input.x ?? 0, input.z ?? 0, !!input.interact, !!input.restart);
    draw(interpolate, frameCpu ? performance.now() - simulationStart : 0);
    for (const event of frame.game_events || []) {
      if (event.kind === "save_game") {
        try { save(event.name || "quick"); }
        catch (error) { options.onSaveError?.(error); console.warn("Game save:", error); }
      }
    }
    const transition = frame.game_events?.find(
      (event) => event.kind === "load_scene" || event.kind === "load_game",
    );
    if (transition)
      void (transition.kind === "load_game" ? load(transition.name || "quick") : changeScene(transition.name)).catch((e) => {
        window.engineError = e.message;
        console.error(e);
      });
    return frame;
  }
  let gamepadsAvailable = typeof navigator.getGamepads === "function";
  function activeGamepad() {
    if (!gamepadsAvailable) return;
    try {
      for (const pad of navigator.getGamepads()) if (pad) return pad;
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
      gamepadsAvailable = false;
    }
  }
  let lastCamera;
  function loop(now) {
    if (stopped) return;
    if (!paused && !document.hidden) {
      step(previous === null ? 0 : Math.min(0.1, (now - previous) / 1000), input.sample(activeGamepad()), true);
      if (profile && !changing) {
        const camera = frame.camera;
        const moving = lastUpdates > 0 || lastPoses > 0 ||
          camera.eye.some((v, i) => v !== lastCamera?.eye[i]) ||
          camera.target.some((v, i) => v !== lastCamera?.target[i]);
        lastCamera = camera;
        profile.frame(now, { loading: requests.size > 0, moving });
      }
      previous = now;
    } else previous = null;
    raf = requestAnimationFrame(loop);
  }
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const maxDpr = options.maxPixelRatio || 2;
    const dpr = devicePixelRatio || 1;
    const [w, h] = profile
      ? profile.dimensions(rect.width, rect.height, dpr, { maxDpr })
      : [rect.width, rect.height].map(n => Math.max(1, Math.round(n * Math.min(dpr, maxDpr))));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      viewer.resize(w, h);
      if (frame) draw();
    }
  }
  let stopDiagnostics;
  function dispose() {
    stopDiagnostics?.();
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    observer?.disconnect();
    profile?.dispose();
    events.abort();
    debugPanel?.remove();
    debugPacket = undefined;
    generation++;
    for (const req of requests.values()) req.abort();
    requests.clear();
    audio.dispose();
    ui?.dispose();
    viewer?.free();
    game.free();
    loaded.clear();
  }
  try {
    if (options.adaptiveQuality !== false) {
      profile = createAdaptiveProfile({
        storageKey: "engine.quality.v1." + saveKey,
        onTier: () => { if (viewer && !stopped) resize(); },
      });
      profile.setMode(options.quality ?? "auto");
    }
    if (!(options.forceWebGL ?? profile?.forceWebGL) && navigator.gpu) {
      try {
        viewer = await Viewer.create(canvas, false);
      } catch {
        const next = canvas.cloneNode(false);
        canvas.replaceWith(next);
        canvas = next;
      }
    }
    viewer ||= await Viewer.create(canvas, true);
    viewer.set_incremental_uploads(options.incrementalUploads !== false);
    resize();
    synchronize(game, false, true);
    await preload(frame, sceneAddress, selections);
    if (options.ui !== false)
      ui = attachPlayerUI(
        canvas.parentElement,
        { input, audio, action, pause, command: (name) => game.command(name), save, load,
          listSaves: slots.list, deleteSave: (slot = "quick") => slots.remove(slot) },
        { saveKey, paused, layout: options.ui },
      );
    resize();
    draw();
    canvas.parentElement.addEventListener("pointerdown", audio.unlock, {signal: events.signal});
    window.addEventListener("keydown", audio.unlock, {signal: events.signal});
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
    window.addEventListener("keydown", (e) => key(e, true), {
      signal: events.signal,
    });
    window.addEventListener("keyup", (e) => key(e, false), {
      signal: events.signal,
    });
    window.addEventListener(
      "blur",
      () => {
        input.clear();
        previous = null;
      },
      { signal: events.signal },
    );
    if (options.diagnostics || new URLSearchParams(location.search).get("stats") === "1") {
      stopDiagnostics = createDiagnostics(
        typeof options.diagnostics === "function" ? options.diagnostics : undefined,
      );
    }
    raf = requestAnimationFrame(loop);
    return {
      step: (dt, input, interpolate) => structuredClone(step(dt, input, interpolate)),
      changeScene,
      setPhysicsDebug,
      physicsDebug: () => debugPacket ? decode(debugPacket) : null,
      setMuted: value => audio.setMuted(value),
      setQuality(mode) {
        if (stopped || !profile) throw Error("Adaptive quality unavailable");
        profile.setMode(mode);
      },
      setLodMode(mode) {
        if (changing || stopped) throw Error("LOD mode unavailable during scene change or after dispose");
        lodMode = checkedLodMode(mode);
        present();
      },
      setIncrementalUploads(enabled) {
        viewer.set_incremental_uploads(enabled);
      },
      save,
      load,
      listSaves: slots.list,
      deleteSave: (slot = "quick") => slots.remove(slot),
      command: (name) => game.command(name),
      state: () => decode(game.frame_bytes(false)),
      resourceStats: () => JSON.parse(viewer.resource_stats()),
      stats: () => {
        const data = viewer.stats?.();
        return {
          loadedAssets: installed.size,
          pendingAssets: loaded.size - installed.size,
          assetInstalls,
          assetEvictions,
          lowDetailInstances: lowInstances,
          qualityTier: profile?.tier ?? null,
          lodMode,
          frameCpuMs: frameCpu && { ...frameCpu },
          frameEntitiesExamined: game.frame_entities_examined?.() ?? null,
          frameFullScan: game.frame_full_scan?.() ?? null,
          framePacketBytes: lastPacketBytes,
          frameEntityUpdates: lastUpdates,
          framePoseUpdates: lastPoses,
          largestInputBytes: decodedHighWater,
          world: JSON.parse(game.stats()),
          changing,
          graphics: typeof data === "string" ? JSON.parse(data) : data,
        };
      },
      getBindings: input.getBindings,
      setBinding: input.setBinding,
      resetBindings: input.resetBindings,
      backend: () => viewer.backend(),
      action,
      pause,
      resume: () => pause(false),
      loadAsset,
      dispose,
      capture: () => {
        draw();
        return new Promise((resolve, reject) =>
          canvas.toBlob(
            (b) =>
              b ? resolve(b) : reject(new Error("Canvas capture failed")),
            "image/png",
          ),
        );
      },
    };
  } catch (e) {
    dispose();
    throw e;
  }
}
