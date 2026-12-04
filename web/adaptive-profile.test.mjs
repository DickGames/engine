import test from "node:test";
import assert from "node:assert/strict";
import {
  createAdaptiveProfile,
  mobileProfile,
  adaptiveQuality,
  initialTier,
  pixelRatio,
} from "./adaptive-profile.mjs";
test("Apple phones, desktop-UA iPads, touch PCs and explicit override", () => {
  const detect = (
    userAgent,
    platform,
    maxTouchPoints,
    coarse = false,
    q = "",
  ) =>
    mobileProfile(
      { userAgent, platform, maxTouchPoints },
      coarse,
      new URLSearchParams(q),
    );
  assert(detect("iPhone", "", 0));
  assert(detect("Safari", "MacIntel", 5));
  assert(!detect("Safari", "MacIntel", 0));
  assert(!detect("Chrome", "Win32", 10));
  assert(detect("Android", "Linux", 5, true));
  assert(!detect("iPhone", "", 5, true, "profile=desktop"));
});
test("rotation preserves pixel budget and desktop dimensions", () => {
  assert.equal(
    pixelRatio(390, 844, 3, true, 0.92),
    pixelRatio(844, 390, 3, true, 0.92),
  );
  assert(pixelRatio(1024, 1366, 2, true, 1) ** 2 * 1024 * 1366 <= 380001);
  assert.equal(pixelRatio(1360, 840, 1, false, 1), 1);
});
function run(a, n, avg, p95 = avg, loading = false, moving = true) {
  for (let i = 0; i < n; i++) a.sample(avg, p95, loading, moving);
  return a.tier;
}
test("slow devices shed work during downloads, stable 30 Hz stays economical", () => {
  const a = adaptiveQuality(1);
  assert.equal(a.tier, 1);
  assert.equal(run(a, 2, 43, 55, true), 0);
  assert.equal(run(a, 100, 33.3), 0);
  assert.equal(a.learned, "0");
});
test("only smooth moving scenes qualify for the two most expensive tiers", () => {
  const a = adaptiveQuality(1);
  assert.equal(run(a, 50, 16, 17, true), 1);
  assert.equal(run(a, 50, 16, 17, false, false), 2);
  assert.equal(run(a, 3, 16), 3);
  assert.equal(run(a, 14, 16), 4);
  run(a, 12, 16);
  assert.equal(a.learned, "3");
  assert.equal(initialTier({}, true, a.learned), 2);
  assert.equal(initialTier({}, true, "4"), 1);
});
test("thermal slowdown, long tail and recovery cooldown", () => {
  const a = adaptiveQuality(2);
  assert.equal(run(a, 28, 16), 4);
  assert.equal(run(a, 2, 22, 45), 3);
  assert.equal(run(a, 59, 16), 3);
  assert.equal(run(a, 14, 16), 4);
  assert.equal(run(a, 1, 80), 2);
  assert.equal(run(a, 2, 41), 1);
});
test("pause clears partial samples and loading prevents learning", () => {
  const a = adaptiveQuality(1);
  run(a, 7, 16);
  a.pause();
  assert.equal(run(a, 1, 16), 1);
  run(a, 25, 16, 17, true);
  assert.equal(a.learned, null);
});

test("desktop, tablet and constrained laptop start differently but share the full range", () => {
  assert.equal(initialTier({}, false, null), 3);
  assert.equal(initialTier({ deviceMemory: 2 }, false, null), 1);
  assert.equal(initialTier({ hardwareConcurrency: 2 }, false, null), 1);
  assert.equal(initialTier({}, false, "0"), 0);
  assert.equal(initialTier({}, true, "3"), 2);
  assert.equal(run(adaptiveQuality(3), 2, 33), 2);
  assert.equal(run(adaptiveQuality(0), 50, 16), 4);
});

function clock(profile) {
  let now = 0;
  profile.frame(now);
  return (ms = 16, options = {}) => {
    for (let i = 0; i < 100; i++) {
      now += ms;
      const result = profile.frame(now, options);
      if (result) return result;
    }
    assert.fail("missing frame statistics");
  };
}

test("a standalone profile applies the initial budget and switches manual and automatic tiers", () => {
  const changes = [];
  const p = createAdaptiveProfile({
    query: new URLSearchParams("profile=mobile&gpu"),
    onTier: (tier) => changes.push([tier, p.tier]),
  });
  assert.equal(p.tier, 1);
  assert.equal(p.compact, true);
  assert.equal(p.forceWebGL, false);
  assert.deepEqual(p.dimensions(390, 844, 3), [359, 776]);
  assert.equal(p.setMode("high"), true);
  assert.equal(p.setMode("high"), false);
  assert.deepEqual(p.dimensions(390, 844, 3, { maxDpr: 1 }), [390, 844]);
  const next = clock(p);
  for (let i = 0; i < 12; i++) assert.equal(next(80).tier, 4);
  assert.equal(p.setMode("normal"), true);
  assert.equal(p.setMode("auto"), true);
  assert.deepEqual(changes, [
    [4, 4],
    [2, 2],
    [1, 1],
  ]);
  assert.throws(() => p.setMode("unrecognized"), RangeError);
  p.dispose();
  assert.equal(p.frame(0), null);
  assert.equal(p.setMode("high"), false);
});

test("rendered windows track motion and sustained loading, and save only settled automatic quality per game", () => {
  const db = new Map();
  const storage = {
    getItem: (key) => db.get(key),
    setItem: (key, value) => db.set(key, value),
  };
  const options = {
    storage,
    storageKey: "test.game",
    query: new URLSearchParams("profile=mobile"),
  };
  const p = createAdaptiveProfile(options);
  assert(p.forceWebGL);
  let now = 0;
  p.frame(now);
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 35; j++) p.frame((now += 16), { loading: j < 10 });
  }
  assert.equal(p.tier, 1);
  assert.equal(db.size, 0);
  for (let i = 0; i < 35 * 22; i++)
    p.frame((now += 16), { moving: false, loading: i % 35 === 1 });
  assert.equal(p.tier, 2);
  assert.equal(db.get("test.game.mobile"), "2");
  const restored = createAdaptiveProfile(options);
  assert.equal(restored.initial, 2);
  const independent = createAdaptiveProfile({
    ...options,
    storageKey: "another.game",
  });
  assert.equal(independent.initial, 1);
  for (const instance of [p, restored, independent]) instance.dispose();
});

test("visibility, explicit pause, long gaps and disposal isolate frame windows", () => {
  const page = new EventTarget(),
    p = createAdaptiveProfile({ document: page });
  p.frame(0);
  p.frame(30);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  assert.equal(p.frame(800), null);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  assert.equal(p.frame(1600), null);
  p.pause();
  assert.equal(p.frame(2400), null);
  assert.equal(p.frame(5000), null);
  let sample;
  for (let j = 1; j <= 35; j++) sample = p.frame(5000 + 16 * j);
  assert.deepEqual([sample.avg, sample.p95, sample.recentP95], [16, 16, 16]);
  p.dispose();
  p.dispose();
});

test("motion counters are sampled once per window, storage failures do not stop adaptation", () => {
  let moving = 0,
    reads = 0;
  const p = createAdaptiveProfile({
    nav: {},
    query: new URLSearchParams("profile=desktop&gl"),
    storageKey: "demo",
    storage: {
      getItem() {
        throw Error();
      },
      setItem() {
        throw Error();
      },
    },
    takeMotionFrames() {
      reads++;
      return moving;
    },
  });
  assert(p.forceWebGL);
  const next = clock(p);
  for (let i = 0; i < 15; i++) assert.equal(next().tier, 3);
  moving = 3;
  next();
  next();
  const promoted = next();
  assert.equal(promoted.changed, true);
  assert.equal(promoted.tier, 4);
  assert.equal(reads, 19);
  assert.equal(next(80).tier, 2);
  p.dispose();
});

test("intentional pacing reports real intervals without learning or polluting active samples", () => {
  const saved = [];
  const profile = createAdaptiveProfile({
    storageKey: "test",
    storage: { getItem: () => "3", setItem: (...args) => saved.push(args) },
  });
  const tier = profile.tier;
  let sample;
  for (let t = 0; t < 12000; t += 50)
    sample = profile.frame(t, { paced: true }) ?? sample;
  assert.equal(sample.avg, 50);
  assert.equal(profile.tier, tier);
  assert.deepEqual(saved, []);
  for (let t = 12000; t < 13000; t += 16)
    sample = profile.frame(t) ?? sample;
  assert.equal(sample.p95, 16);
  assert.equal(profile.tier, tier);
});
