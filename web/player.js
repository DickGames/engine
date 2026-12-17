import {districtCache} from "./district-cache.mjs";
import { createAdaptiveProfile } from "./adaptive-profile.mjs";
import { createDiagnostics, createTimeline, gpuTimer } from "./diagnostics.js";
import { decode } from "./msgpack/decode.mjs";
import initViewer, { Viewer } from "./game_viewer.js";
import { openSaveSlots, relativeScene, sceneFromSave } from "./save-slots.js";
import { bindPlayerInputLifecycle, createPlayerInput } from "./input-bindings.mjs";
import { createPlayerAudio } from "./player-audio.mjs";
import { attachPlayerUI } from "./player-ui.js";

function resolveSaveSlots(saveKey, options) {
  if (options.saveSlots === undefined) {
    return openSaveSlots(saveKey, () => options.saveStorage || window.localStorage);
  }
  const adapter = options.saveSlots;
  if (!adapter || typeof adapter !== "object") {
    throw TypeError("Expected saveSlots adapter object with read, write, list, and remove methods");
  }
  for (const method of ["read", "write", "list", "remove"]) {
    if (typeof adapter[method] !== "function") {
      throw TypeError("Invalid saveSlots adapter: missing " + method + " method");
    }
  }
  return adapter;
}

export async function startGame(canvas, sceneURL, options = {}) {
  function checkedLodMode(mode) {
    if (mode !== "auto" && mode !== "full") throw Error("Expected LOD mode auto or full");
    return mode;
  }
  let lodMode = checkedLodMode(options.lodMode ?? "auto");
  let sceneAddress = new URL(sceneURL, document.baseURI);
  const gameRoot = new URL("./", sceneAddress);
  const saveKey = options.saveKey || sceneAddress.pathname;
  const slots = resolveSaveSlots(saveKey, options);
  const listSaves = () => slots.list();
  const deleteSave = (slot = "quick") => slots.remove(slot);
  const gameAddress = new URL(options.gameURL || "./game.js", import.meta.url);
  const checked = async (url,signal) => {
    const response = await fetch(url,{signal});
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
  let graphicsState="ready", graphicsEpoch=0, restores=0, recoveryError=null;
  let reflections=options.reflections!==false, lightmap=options.lightmap!==false,
    incremental=options.incrementalUploads!==false, smoothing=!!options.poseSmoothing, crowd;
  let poseContacts,posePoints,reaches,contactLead=0;
  const samples=options.samples ?? Number(new URLSearchParams(location.search).get("samples") ?? 1);
  function configureViewer(){
    viewer.set_reflections(reflections);
    viewer.set_lightmap_enabled(lightmap);
    viewer.set_incremental_uploads(incremental);
    if(smoothing)viewer.set_pose_smoothing(true);
    if(crowd)viewer.set_crowd(...crowd);
    if(reaches)viewer.set_reaches(reaches);
    if(posePoints)viewer.set_pose_points(posePoints);
    if(contactLead)viewer.set_pose_contact_lead(contactLead);
    if(poseContacts)viewer.set_pose_contacts(poseContacts);
    if(inspectionCamera)viewer.inspection_camera(JSON.stringify(inspectionCamera));
  }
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
  let inputLifecycle;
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
  const cache=districtCache(options.districtCacheBytes);
  const {remember,recall,resize:setDistrictCacheBytes}=cache;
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
  const timeline = options.trace || new URLSearchParams(location.search).get("trace")==="1"
    ? createTimeline() : null;
  let gpu;
  let traceFrame=0, traceRequest=0, traceResource=0, traceDistrict;
  const safeId=id=>typeof id==="string" && /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(id) && id.length<=128 ? id : undefined;
  const tracePoint=()=>({frame:traceFrame,tick:frame?.tick,district:traceDistrict});
  const resourceIds=new Map();
  function resourceId(href) {
    if (!resourceIds.has(href)) resourceIds.set(href,++traceResource);
    return resourceIds.get(href);
  }
  let decodedHighWater = 0;
  async function ensureAsset(path, address = sceneAddress, object, district=traceDistrict) {
    if (stopped) throw Error("Game is closed");
    const href = new URL(path, address).href;
    if (!loaded.has(href)) {
      const controller = new AbortController();
      requests.set(href, controller);
      const context=timeline && {...tracePoint(),district,object:safeId(object),request:++traceRequest,resource:resourceId(href)};
      const queued=timeline?.begin("asset.queue",{...context,lane:"wait"});
      const task = loadQueue.then(async () => {
        queued?.();
        if (controller.signal.aborted) return;
        let data=recall(href);
        if (!data) {
          const received=timeline?.begin("asset.fetch",{...context,lane:"wait"});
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
          received?.();
          const copied=timeline?.begin("asset.copy",context);
          data = new Uint8Array(length);
          let at = 0;
          for (const bytes of chunks) {
            data.set(bytes, at);
            at += bytes.length;
          }
          chunks.length = 0;
          copied?.();
          if (href.startsWith(objectRoot.href)) {
            const {verifyDistrictBytes}=await districtTools();
            await verifyDistrictBytes(href.slice(objectRoot.href.length),data);
            if (!controller.signal.aborted && !stopped) remember(href,data);
          }
        }
        if (!stopped && loaded.get(href) === task) {
          const installedSpan=timeline?.begin("asset.install",context);
          try { viewer.install_glb(href, data); } finally { installedSpan?.(); }
          assetInstalls++;
          installed.add(href);
          decodedHighWater = Math.max(decodedHighWater, data.byteLength);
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
  let groups=[];
  const preload = async (frame, address, states, district=traceDistrict, candidates=groups, camera=inspectionCamera??frame.camera, signal) => {
    // Only the initial visible variant is required. Asset uploads are serialized.
    const refs = new Set(),covered=new Set();
    if(candidates.length){
      const byId=new Map(frame.entities.map(e=>[e.id,e]));
      for(const g of candidates){
        signal?.throwIfAborted();
        if(g.choose(byId,camera.eye,lodMode==="full")!=="far")continue;
        try{
          await ensureAsset(g.href,address,g.members[0].id,district);
          failed.delete(g.href);
          refs.add(g.href);
          for(const m of g.members)covered.add(m.id);
        }catch(error){
          signal?.throwIfAborted();
          if(stopped)throw error;
          failed.add(g.href);
          console.warn("Group unavailable, loading individual models",error.message);
        }
      }
    }
    for (const entity of frame.entities) {
      signal?.throwIfAborted();
      if(covered.has(entity.id))continue;
      if (!entity.visible || !entity.asset) continue;
      const state = selection(entity, camera, address, states);
      refs.add(state.desired);
      try {
        await ensureAsset(state.desired,address,entity.id,district);
        failed.delete(state.desired);
      } catch (error) {
        signal?.throwIfAborted();
        const alternate = fallback(state);
        if (!alternate || stopped) throw error;
        failed.add(state.desired);
        console.warn(
          "LOD transfer failed; using the other tier",
          error.message,
        );
        refs.add(alternate);
        await ensureAsset(alternate,address,entity.id,district);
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
    // Preserve the Rust JSON verbatim. Parsing and re-encoding game state
    // here would round integer identifiers above Number.MAX_SAFE_INTEGER.
    return slots.write(slot, activeDistrict
      ? '{"districtRelease":'+JSON.stringify(activeDistrict)+','+text.slice(1)
      : text);
  }
  const base=new URL("districts/manifest.json",gameRoot);
  const objectRoot=new URL("objects/",base);
  const districtTools=()=>import(new URL("districts/districts.mjs",gameRoot));
  async function load(slot = "quick", options = {}) {
    const request = beginTransition();
    const text = await slots.read(slot);
    request.throwIfAborted();
    if (stopped) throw Error("Game is closed");
    if (typeof text !== "string") throw TypeError("Expected save slot data string");
    const url=sceneFromSave(text,saveKey,gameRoot);
    const ref=JSON.parse(text).districtRelease;
    if (ref===undefined) return installScene(url,text,undefined,url,undefined,request);
    const {restoreDistrict}=await districtTools();
    request.throwIfAborted();
    const latest=options?.latestDistrict===true;
    const world=await restoreDistrict(base,ref,latest,request);
    request.throwIfAborted();
    return enterDistrict(world,ref.id,request,text,latest ? undefined : url);
  }
  let inspectionCamera=null;
  let districtManifest,activeDistrict,logicalScene=sceneAddress;
  let transition, installing=Promise.resolve();
  function beginTransition() {
    if (stopped) throw Error("Game is closed");
    if(graphicsState!=="ready")throw Error("Graphics unavailable");
    transition?.abort();
    transition=new AbortController();
    return transition.signal;
  }
  async function changeDistrict(id) {
    const request=beginTransition();
    const {validateDistricts}=await districtTools();
    const world=districtManifest ?? validateDistricts(await (await checked(base,request)).json());
    return enterDistrict(world,id ?? world.start,request);
  }
  async function enterDistrict(world,id,request,saved,expectedURL) {
    const {fetchDistrictResource,districtRelease,districtGroups}=await districtTools();
    const district=world.districts.find(d=>d.id===id);
    if (!district) throw Error("Unknown district");
    const url=new URL(district.scene,objectRoot);
    if (expectedURL && expectedURL.href!==url.href) throw Error("District checkpoint scene mismatch");
    const ref={...await districtRelease(world),id};
    // Standard games construct physics directly from the compiled scene.
    // External collision pages require an embedded host with an activation hook.
    if (district.required.some(key=>key!==district.scene))
      throw Error("External support pages require districtStream activation");
    const key=district.scene;
    const size=world.resources[key].bytes;
    const bytes=recall(url.href)??await fetchDistrictResource(base,key,request,size);
    request.throwIfAborted();
    if(bytes.byteLength!==size)throw Error("District resource size mismatch");
    remember(url.href,bytes);
    const logicalURL=new URL(district.source,gameRoot);
    relativeScene(logicalURL,gameRoot);
    return installScene(url,saved,new TextDecoder().decode(bytes),logicalURL,{world,ref,groups:districtGroups(district,url)},request);
  }
  function changeScene(path) {
    const url=new URL(path,logicalScene);
    const target=districtManifest?.districts.find(d=>new URL(d.source,gameRoot).href===url.href);
    return target ? changeDistrict(target.id) : installScene(url);
  }
  // Only one candidate may own temporary viewer resources. Roll it back
  // before starting the next one, including when the previous request failed.
  function installScene(nextURL,saved,verifiedSource,logicalURL=nextURL,district,signal=beginTransition()) {
    const result=installing.then(()=>commitScene(nextURL,saved,verifiedSource,logicalURL,district,signal));
    installing=result.then(()=>{},()=>{});
    return result;
  }
  async function commitScene(nextURL,saved,verifiedSource,logicalURL,district,signal) {
    signal.throwIfAborted();
    if (changing || stopped) throw Error("Scene change unavailable");
    changing = true;
    const serial = ++generation;
    let nextGame;
    const before = new Set(loaded.keys());
    const cancelCandidate=()=>{
      for (const [href,controller] of requests) if (!before.has(href)) controller.abort();
    };
    signal.addEventListener("abort",cancelCandidate,{once:true});
    try {
      const nextSource = verifiedSource ?? await (await checked(nextURL,signal)).text();
      signal.throwIfAborted();
      nextGame = saved === undefined ? new gameModule.Game(nextSource)
        : gameModule.Game.fromSave(nextSource, saveKey, saved);
      const nextSelections = new Map();
      const candidateBytes = nextGame.frame_bytes(false);
      const candidateFrame = decode(candidateBytes);
      const refs = await preload(
        candidateFrame,
        nextURL,
        nextSelections,
        district?.ref.id ?? null,
        district?.groups ?? [],undefined,signal,
      );
      signal.throwIfAborted();
      if (stopped || serial !== generation)
        throw Error("Scene change cancelled");
      // Submit the candidate surface before releasing the live runtime or its models.
      const oldFrame = frame, oldAddress = sceneAddress, oldSelections = selections;
      const oldDistrict=traceDistrict,oldGroups=groups;
      groups=district?.groups??[];
      traceDistrict=district?.ref.id;
      frame = candidateFrame;
      sceneAddress = nextURL;
      selections = nextSelections;
      try {
        synchronize(nextGame, false, true);
        present();
      } catch (error) {
        groups=oldGroups;
        traceDistrict=oldDistrict;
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
      logicalScene=logicalURL;
      activeDistrict=district?.ref;
      if (district) districtManifest=district.world;
      nextGame = null;
      pinned.clear();
      evictExcept(refs);
      previous = null;
      input.clear();
    } catch (e) {
      if (!stopped) evictExcept(before);
      throw e;
    } finally {
      signal.removeEventListener("abort",cancelCandidate);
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
    const point=timeline && tracePoint();
    const encoded=timeline?.begin("frame.encode",point);
    const packet = source.frame_delta(interpolate && !debugEnabled, reset);
    encoded?.();
    const applyStart = frameCpu && performance.now();
    if (frameCpu) frameCpu.deltaEncode = applyStart - encodeStart;
    const decoded=timeline?.begin("frame.decode",point);
    const delta = decode(packet);
    if(point)point.tick=delta.tick;
    decoded?.();
    if (!delta.reset && delta.sequence !== sequence + 1) {
      return synchronize(source, interpolate, true);
    }
    const applied=timeline?.begin("frame.apply",point);
    try {
      viewer.apply_delta(packet);
    } catch (error) {
      applied?.();
      if (!delta.reset) return synchronize(source, interpolate, true);
      throw error;
    }
    applied?.();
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
    frame = {version, tick, camera, lighting:delta.reuse_lighting?frame.lighting:lighting, hud, game_events, entities};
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
    const context=timeline && tracePoint();
    const presented=timeline?.begin("render.submit",context);
    const presentStart = frameCpu && performance.now();
    if(context && !gpu) viewer.tag_gpu_frame(context.frame,context.tick??0,context.district);
    const endGpu=gpu?.begin(context);
    try { present(); } finally { endGpu?.(); presented?.(); }
    const updated=timeline?.begin("audio.ui",context);
    const uiStart = frameCpu && performance.now();
    if (frameCpu) frameCpu.present = uiStart - presentStart;
    audio.update(frame);
    ui?.update(frame);
    options.onFrame?.(structuredClone(frame));
    updated?.();
    if (frameCpu) frameCpu.ui = performance.now() - uiStart;
    return frame;
  }
  function present() {
    if(graphicsState!=="ready")return;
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
    const overrides=groups.length?new Map():null,waiting=[];
    const replace=(index,replacement)=>{
      if(appliedAssets.get(index)!==replacement){indices.push(index);assets.push(replacement);}
    };
    const useGroup=g=>{
      keep.add(g.href);
      g.showing=true;
      g.members.forEach((m,i)=>overrides.set(m.id,i===0?g.href:""));
    };
    if(groups.length){
      const byId=new Map(frame.entities.map(e=>[e.id,e]));
      for(const g of groups){
        const mode=g.choose(byId,(inspectionCamera??frame.camera).eye,lodMode==="full");
        if(mode==="far"){
          keep.add(g.href);
          if(installed.has(g.href)){useGroup(g);continue;}
          if(!changing&&!loaded.has(g.href)&&!failed.has(g.href)){
            const serial=generation;
            void ensureAsset(g.href,sceneAddress,g.members[0].id).then(()=>{
              if(!stopped&&!changing&&serial===generation)present();
            },error=>{
              if(!stopped&&serial===generation&&error?.name!=="AbortError"){
                failed.add(g.href);
                console.warn("Group unavailable, keeping individual models",error.message);
                present();
              }
            });
          }
        }
        if(mode==="near"&&g.showing&&installed.has(g.href))waiting.push(g);
        else g.showing=false;
      }
    }
    const replacements=overrides?new Map():null;
    frame.entities.forEach((entity, index) => {
      if (!entity.asset || !entity.visible) return;
      if(overrides?.has(entity.id))return;
      visible.add(entity.id);
      const state = selection(
        entity,
        inspectionCamera ?? frame.camera,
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
        void ensureAsset(href,sceneAddress,entity.id).then(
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
      if(replacements)replacements.set(entity.id,active||"");
      else replace(index,active||"");
    });
    for(const g of waiting){
      if(g.members.every(m=>installed.has(replacements.get(m.id))))g.showing=false;
      else useGroup(g);
    }
    if(overrides)frame.entities.forEach((entity,index)=>{
      if(!entity.asset||!entity.visible)return;
      const replacement=overrides.get(entity.id)??replacements.get(entity.id);
      replace(index,replacement);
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
    if (changing || graphicsState!=="ready") return frame;
    if(timeline)traceFrame++;
    const context=timeline && tracePoint();
    const simulated=timeline?.begin("simulation",context);
    const simulationStart = frameCpu && performance.now();
    game.step_input(dt, input.x ?? 0, input.z ?? 0, !!input.interact, !!input.restart);
    simulated?.();
    draw(interpolate, frameCpu ? performance.now() - simulationStart : 0);
    for (const event of frame.game_events || []) {
      if (event.kind === "save_game") {
        try {
          const result = save(event.name || "quick");
          if (result && typeof result.then === "function") {
            void Promise.resolve(result).catch((error) => {
              options.onSaveError?.(error);
              console.warn("Game save:", error);
            });
          }
        } catch (error) {
          options.onSaveError?.(error);
          console.warn("Game save:", error);
        }
      }
    }
    const transition = frame.game_events?.find(
      (event) => event.kind === "load_scene" || event.kind === "load_game",
    );
    if (transition)
      void (transition.kind === "load_game" ? load(transition.name || "quick") : changeScene(transition.name)).catch((e) => {
        if (e.name==="AbortError") return;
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
    if (graphicsState==="ready" && !paused && !document.hidden) {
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
    if(graphicsState!=="ready" || stopped)return;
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
  let webgl=false, watchingDevice=false, recovery, detachDevice;
  function watchDevice(){
    if(webgl)return;
    const device=canvas.getContext("webgpu")?.getConfiguration?.()?.device;
    watchingDevice=!!device;
    if(!device)return;
    detachDevice?.();
    let detach;
    const detached=new Promise(resolve=>{detach=resolve});
    detachDevice=detach;
    const owner=viewer;
    Promise.race([device.lost,detached]).then(info=>{
      if(!info||stopped||owner!==viewer)return;
      invalidateGraphics();
      void restoreGraphics();
    });
  }
  function invalidateGraphics(){
    graphicsState="lost";
    graphicsEpoch++;
    recovery?.abort();
    generation++;
    transition?.abort();
    for(const request of requests.values())request.abort();
    loaded.clear();
    installed.clear();
    failed.clear();
    appliedAssets.clear();
    gpu?.dispose();
    gpu=undefined;
    previous=null;
    input.clear();
    profile?.pause();
  }
  let rebuilding=Promise.resolve();
  function restoreGraphics(){
    const epoch=graphicsEpoch;
    const signal=(recovery=new AbortController()).signal;
    const current=()=>!stopped && epoch===graphicsEpoch;
    graphicsState="restoring";
    recoveryError=null;
    rebuilding=rebuilding.then(async()=>{
      await installing;
      if(!current())return;
      const replacement=await Viewer.create_profiled(canvas,webgl,samples,!!timeline);
      if(!current()){replacement.free();return}
      const old=viewer;
      viewer=replacement;
      old.free();
      if(webgl && timeline)gpu=gpuTimer(canvas.getContext("webgl2"));
      watchDevice();
      configureViewer();
      synchronize(game,lastInterpolate,true);
      for(const href of pinned){
        await ensureAsset(href);
        if(!current())return;
      }
      await preload(frame,sceneAddress,selections,traceDistrict,groups,undefined,signal);
      if(!current())return;
      graphicsState="ready";
      resize();
      present();
      previous=null;
      restores++;
    }).catch(error=>{
      if(!current())return;
      graphicsState="failed";
      recoveryError=String(error);
      console.error("Graphics recovery failed",error);
    });
    return rebuilding;
  }
  let stopDiagnostics;
  function dispose() {
    stopDiagnostics?.();
    if (stopped) return;
    stopped = true;
    inputLifecycle?.dispose();
    inputLifecycle = undefined;
    detachDevice?.();
    recovery?.abort();
    transition?.abort();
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
    gpu?.dispose();
    viewer?.free();
    game.free();
    loaded.clear();
    setDistrictCacheBytes(0);
  }
  try {
    if (options.adaptiveQuality !== false) {
      profile = createAdaptiveProfile({
        storageKey: "engine.quality.v1." + saveKey,
        onTier: () => { if (viewer && !stopped) resize(); },
      });
      profile.setMode(options.quality ?? "auto");
    }
    if (![1,4].includes(samples)) throw Error("Expected samples 1 or 4");
    if (!(options.forceWebGL ?? profile?.forceWebGL) && navigator.gpu) {
      try {
        viewer = await Viewer.create_profiled(canvas, false,samples,!!timeline);
      } catch {
        const next = canvas.cloneNode(false);
        canvas.replaceWith(next);
        canvas = next;
      }
    }
    if (!viewer) {
      viewer = await Viewer.createSampled(canvas, true,samples);
      if (timeline) gpu=gpuTimer(canvas.getContext("webgl2"));
    }
    configureViewer();
    resize();
    synchronize(game, false, true);
    await preload(frame, sceneAddress, selections);
    if (options.ui !== false)
      ui = attachPlayerUI(
        canvas.parentElement,
        { input, audio, action, pause, command: (name) => game.command(name), save, load,
          listSaves, deleteSave },
        { saveKey, paused, layout: options.ui },
      );
    resize();
    draw();
    canvas.parentElement.addEventListener("pointerdown", audio.unlock, {signal: events.signal});
    window.addEventListener("keydown", audio.unlock, {signal: events.signal});
    webgl=viewer.backend()==="Gl";
    watchDevice();
    if(webgl){
      canvas.addEventListener("webglcontextlost",event=>{
        event.preventDefault();
        invalidateGraphics();
      },{signal:events.signal});
      canvas.addEventListener("webglcontextrestored",restoreGraphics,{signal:events.signal});
    }
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
    window.addEventListener("keydown", (e) => key(e, true), {
      signal: events.signal,
    });
    window.addEventListener("keyup", (e) => key(e, false), {
      signal: events.signal,
    });
    inputLifecycle = bindPlayerInputLifecycle(input, options.inputLifecycle);
    window.addEventListener(
      "blur",
      () => {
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
      changeDistrict,
      setDistrictCacheBytes,
      async inspectCamera(camera) {
        if (changing || stopped) throw Error("Camera unavailable");
        const next=camera==null ? null : structuredClone(camera);
        if (next) {
          next.fov ??= 50;
          if (![next.eye,next.target].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)) ||
              next.eye.every((v,i)=>v===next.target[i]) || !(Number.isFinite(next.fov)&&next.fov>=1&&next.fov<179))
            throw Error("Invalid inspection camera");
        }
        const previous=inspectionCamera;
        inspectionCamera=next;
        try {
          await preload(frame,sceneAddress,new Map(),traceDistrict,groups,next??frame.camera);
          viewer.inspection_camera(next ? JSON.stringify(next) : undefined);
          present();
        } catch (error) {
          inspectionCamera=previous;
          viewer.inspection_camera(previous ? JSON.stringify(previous) : undefined);
          present();
          throw error;
        }
      },
      setReflections(enabled){viewer.set_reflections(reflections=!!enabled);present();},
      setLightmap(enabled){viewer.set_lightmap_enabled(lightmap=!!enabled);present();},
      setPhysicsDebug,
      characterOnFloor: id => game.character_on_floor?.(id) ?? null,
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
      setCrowd(actors, {near=6,far=18,hysteresis=0.1,middleHz=24,farHz=10,farShadows=false}={}) {
        const args=[JSON.stringify(actors),near,far,hysteresis,middleHz,farHz,farShadows];
        viewer.set_crowd(...args);
        // Mirror the renderer's pruning so recovery cannot resurrect a
        // removed actor's windows or assign them to a different outfit.
        if(poseContacts){
          const old=JSON.parse(crowd[0]),next=JSON.parse(args[0]);
          poseContacts=JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(poseContacts))
            .filter(([id])=>Object.hasOwn(next,id)&&old[id]?.group===next[id]?.group)));
        }
        crowd=args;
      },
      setReaches(chains) {
        const json=JSON.stringify(chains);
        viewer.set_reaches(json);
        reaches=json;
      },
      setPosePoints(points) {
        const json=JSON.stringify(points);
        viewer.set_pose_points(json);
        posePoints=json;
      },
      posePoints:()=>JSON.parse(viewer.pose_points()),
      setPoseContactLead(seconds) {
        if(!Number.isFinite(seconds)||seconds<0)throw Error("Expected finite nonnegative contact lead");
        viewer.set_pose_contact_lead(seconds);
        contactLead=seconds;
      },
      setPoseContacts(windows) {
        const json=JSON.stringify(windows);
        viewer.set_pose_contacts(json);
        poseContacts=json==="{}"?undefined:json;
      },
      setPoseSmoothing(enabled) {
        viewer.set_pose_smoothing(smoothing=!!enabled);
      },
      setIncrementalUploads(enabled) {
        viewer.set_incremental_uploads(incremental=!!enabled);
      },
      save,
      load,
      listSaves,
      deleteSave,
      command: (name) => game.command(name),
      state: () => decode(game.frame_bytes(false)),
      traceReport: (memoryOnly=false) => {
        if (!timeline && !memoryOnly) return null;
        const {models,instanceCacheCpuCapacityBytes}=JSON.parse(viewer.resource_stats());
        const owners=new Map();
        for (const [id,state] of selections) {
          for (const href of new Set([state.rendered,state.desired])) {
            if (!href) continue;
            if (!owners.has(href)) owners.set(href,[]);
            owners.get(href).push(id);
          }
        }
        for(const g of groups)if(g.showing)owners.set(g.href,g.members.map(m=>m.id));
        for (const entity of frame.entities) {
          if (entity.asset || !entity.visible) continue;
          const key=entity.shape ?? "box";
          if (!owners.has(key)) owners.set(key,[]);
          owners.get(key).push(entity.id);
        }
        // Never export request URLs (they can contain signed query strings).
        const assets=Object.entries(models).map(([href,bytes])=>({
          resource:resourceId(href),builtin:["box","sphere"].includes(href)?href:null,pinned:pinned.has(href),owners:owners.get(href) ?? [],
          ...bytes,knownBytes:bytes.vertexBytes+bytes.indexBytes+bytes.materialTextureBytes,
        })).sort((a,b)=>b.knownBytes-a.knownBytes);
        const memory={assets,instanceCacheCpuCapacityBytes};
        if (memoryOnly) return memory;
        const gpuTiming=gpu?.report() ?? JSON.parse(viewer.gpu_report());
        return {...timeline.report(),...memory,gpuTiming,gpuMs:gpuTiming?.samples.at(-1)?.ms ?? null};
      },
      graphicsStatus:()=>({state:graphicsState,restores,error:recoveryError,automatic:webgl||watchingDevice}),
      retryGraphics(){
        if(stopped || (graphicsState!=="failed" && !(graphicsState==="ready"&&!webgl)))throw Error("Graphics recovery unavailable");
        invalidateGraphics();
        return restoreGraphics().then(()=>{if(graphicsState!=="ready")throw Error(recoveryError??"Recovery interrupted")});
      },
      resourceStats: () => JSON.parse(viewer.resource_stats()),
      stats: () => {
        const data = viewer.stats?.();
        return {
          districtCache:cache.stats,
          loadedAssets: installed.size,
          pendingAssets: loaded.size - installed.size,
          assetInstalls,
          assetEvictions,
          lowDetailInstances: lowInstances,
          activeGroups: groups.filter(g=>g.showing).length,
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
