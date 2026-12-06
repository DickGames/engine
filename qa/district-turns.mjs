// Repeated changes of direction across real streamed collision seams.
// The game, renderer, scheduler and fetch path are the exported browser code.
export async function runTurns({ backend, turns }) {
  const root = new URL("/city/", location.href);
  const url = (p) => new URL(p, root).href;
  const gm = await import(url("game.js")),
    vm = await import(url("game_viewer.js"));
  const { districtWorldStream, planDistricts, supportedStep } = await import(
    url("districts/districts.mjs")
  );
  const gameWasm = await gm.default(),
    viewerWasm = await vm.default();
  const game = new gm.Game(await (await fetch(url("scene.json"))).text());
  const viewer = await vm.Viewer.createSampled(
    document.querySelector("canvas"),
    backend === "webgl2",
    1,
  );
  const check = (ok, msg) => {
    if (!ok) throw Error(msg);
  };
  check(
    viewer.backend() === (backend === "webgl2" ? "Gl" : "BrowserWebGpu"),
    "Unexpected renderer",
  );
  const base = url("districts/manifest.json"),
    world = await (await fetch(base)).json();
  const supports = new Set(),
    faults = [],
    snapshots = [],
    intervals = [];
  let installed = 0,
    removed = 0;
  const host = {
    support_world_id: () => game.support_world_id(),
    static_draws: (s) => game.static_draws(s),
    install_support(key, s) {
      check(!supports.has(key), "Duplicate support");
      game.install_support(key, s);
      supports.add(key);
      installed++;
    },
    remove_support(key) {
      check(supports.has(key), "Unknown support");
      game.remove_support(key);
      supports.delete(key);
      removed++;
    },
  };
  const budget = 1024 * 1024,
    transferBudget = 192 * 1024;
  const stream = districtWorldStream(world, host, viewer, {
    base,
    budget,
    transferBudget,
    limit: 4,
    installs: 2,
    installMs: 3,
    cacheBytes: 98304,
    baseCacheBytes: 32768,
    retryMs: 100,
    onError: (key, e) => faults.push({ key, error: String(e) }),
  });
  const position = () => JSON.parse(game.frame()).entities[0].position;
  const district = (x) => "b" + Math.floor(x / 2);
  const memory = () => {
    const meshes = Object.entries(
      JSON.parse(viewer.resource_stats()).models,
    ).filter(([k]) => k.startsWith("@district/"));
    return {
      supports: supports.size,
      meshes: meshes.length,
      modelBytes: meshes.reduce(
        (s, [, m]) => s + m.vertexBytes + m.indexBytes + m.materialTextureBytes,
        0,
      ),
      gameWasm: gameWasm.memory.buffer.byteLength,
      viewerWasm: viewerWasm.memory.buffer.byteLength,
    };
  };
  let legStart = 1,
    legs = 0,
    previousDirection = 0,
    reversals = 0,
    dir = 1,
    frames = 0,
    crossings = 0,
    blocked = 0,
    partial = 0,
    started = false,
    last,
    peakReserved = 0,
    peakTransfer = 0,
    peakPending = 0;
  const visited = new Set(),
    start = performance.now();
  try {
    while (reversals < turns) {
      const now = await new Promise(requestAnimationFrame);
      check(
        !document.hidden && performance.now() - start < 600000,
        "Interrupted or timed out at turn " + reversals,
      );
      const [x, , z] = position(),
        id = district(x);
      // Oscillate across a seam, then move the seam one block every 25 pairs.
      // On a relocation the new target must remain ahead of the current direction.
      const phase = Math.floor(legs / 50) % 10;
      const seam = 2 * (1 + Math.min(phase, 10 - phase));
      const target =
        dir > 0
          ? Math.max(seam + 0.12, legStart + 0.24)
          : Math.min(seam - 0.12, legStart - 0.24);
      const demand = planDistricts(world, {
        position: [x, z],
        velocity: [dir * 3, 0],
        ahead: 1.5,
        supportRadius: 0.32,
        visibleRadius: 2.5,
        detailRadius: 1,
      });
      const r = stream.update(demand);
      check(
        !r.overBudget && r.cache.bytes <= r.cache.budget,
        "Reservation exceeded",
      );
      check(
        r.pressure.inFlight <= transferBudget ||
          r.pressure.oversizedTransfer !== undefined,
        "Transfer budget exceeded",
      );
      peakReserved = Math.max(peakReserved, r.reserved);
      peakTransfer = Math.max(peakTransfer, r.pressure.inFlight);
      peakPending = Math.max(peakPending, r.pending);
      if (!started && !stream.canEnter(id)) continue;
      started = true;
      check(stream.standOn(id), "Missing occupied support " + id);
      if (last !== undefined) intervals.push(now - last);
      last = now;
      const step = supportedStep(world, {
        position: [x, z],
        delta: [dir * 0.05, 0],
        radius: 0.21,
        ready: r.ready,
      });
      check(step.covered, "Uncovered footprint");
      const amount =
        step.fraction === 1 ? 1 : Math.max(0, step.fraction - 0.002);
      if (!amount) blocked++;
      else if (amount < 1) partial++;
      game.step_input(1 / 60, dir * amount, 0, false, false);
      const [next, , nz] = position(),
        nextId = district(next);
      check(
        game.character_on_floor("player") && stream.standOn(nextId),
        "Lost floor at " + next,
      );
      check(
        supportedStep(world, {
          position: [next, nz],
          delta: [0, 0],
          radius: 0.21,
          ready: r.ready,
        }).covered,
        "Uncovered landing",
      );
      check(dir * (next - x) >= -1e-5, "Unexpected reverse displacement");
      if (Math.abs(next - x) > 1e-5) {
        if (previousDirection && dir !== previousDirection) reversals++;
        previousDirection = dir;
      }
      if (nextId !== id) crossings++;
      visited.add(nextId);
      viewer.inspection_camera(
        JSON.stringify({
          eye: [next + 1, 3, 5],
          target: [next, 0.5, 0],
          fov: 45,
        }),
      );
      viewer.apply_delta(game.frame_delta(false, frames === 0));
      viewer.render_current([], [], frames++ / 60);
      if (dir * (next - target) >= -1e-5) {
        legs++;
        dir = -dir;
        legStart = next;
      }
      if (reversals && snapshots.at(-1)?.reversals !== reversals) {
        if (reversals % 50 === 0 || reversals === turns) {
          const snap = {
            reversals,
            frames,
            crossings,
            installed,
            removed,
            cache: r.cache,
            ...memory(),
          };
          snapshots.push(snap);
          await window.checkpoint(snap);
        }
      }
    }
    check(
      crossings >= turns * 0.9 && removed > 0 && installed > removed,
      "Insufficient seam or eviction coverage",
    );
    check(
      faults.length === 1 && faults[0].key === world.districts[1].scene,
      "Expected exactly one recovery " + JSON.stringify(faults),
    );
    stream.dispose();
    const released = memory();
    check(
      !released.supports && !released.meshes && installed === removed,
      "Unreleased resources",
    );
    intervals.sort((a, b) => a - b);
    const q = (p) => intervals[Math.ceil(intervals.length * p) - 1];
    return {
      backend,
      browser: navigator.userAgent,
      reversals,
      frames,
      crossings,
      visited: [...visited],
      blocked,
      partial,
      installed,
      removed,
      budget,
      transferBudget,
      peakReserved,
      peakTransfer,
      peakPending,
      faults,
      p95: q(0.95),
      p99: q(0.99),
      worst: intervals.at(-1),
      snapshots,
      released,
    };
  } finally {
    stream.dispose();
    game.free();
    viewer.free();
  }
}
