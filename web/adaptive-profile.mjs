// Select before creating the surface. iPadOS can identify itself as macOS.
export function mobileProfile(nav, coarse, query) {
  const override = query.get("profile");
  if (override === "mobile" || override === "desktop")
    return override === "mobile";
  return (
    /iPhone|iPod|iPad|Android|Mobile/i.test(nav.userAgent) ||
    (nav.maxTouchPoints > 1 && (/Mac/.test(nav.platform) || coarse))
  );
}

export function pixelRatio(width, height, dpr, mobile, scale) {
  if (!mobile)
    return (
      Math.min(
        dpr,
        1.5,
        1800 / width,
        Math.sqrt(2400000 / Math.max(1, width * height)),
      ) * scale
    );
  // Pixel budget applies in both orientations and on large tablets.
  return Math.min(
    dpr,
    scale * Math.min(1, Math.sqrt(380000 / Math.max(1, width * height))),
  );
}

// Device hints only choose a starting cost. Every device can reach every tier.
export function initialTier(nav, mobile, saved) {
  const limited =
    (nav.deviceMemory > 0 && nav.deviceMemory <= 2) ||
    (nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 2);
  if (limited) return saved === "0" ? 0 : 1;
  if (["0", "1", "2", "3"].includes(saved))
    return Math.min(mobile ? 2 : 3, Number(saved));
  return mobile ? 1 : 3;
}
export function adaptiveQuality(initial) {
  if (!Number.isInteger(initial) || initial < 0 || initial > 4)
    throw new RangeError("Invalid initial tier");
  let tier = initial,
    slow = 0,
    fast = 0,
    moving = 0,
    cooldown = 0,
    stable = 0;
  function clear() {
    slow = fast = moving = stable = 0;
  }
  return {
    get tier() {
      return tier;
    },
    // Never start a new session at the maximum tier.
    get learned() {
      return stable >= 12 ? String(Math.min(3, tier)) : null;
    },
    reset() {
      tier = initial;
      cooldown = 0;
      clear();
    },
    pause: clear,
    sample(avg, p95, loading, motion) {
      if (!Number.isFinite(avg + p95) || avg <= 0) {
        clear();
        return false;
      }
      if (cooldown) cooldown--;
      // Protect a 30 Hz budget on the lower tiers. On higher tiers trade
      // effects for smoother motion before sustained frame time exceeds 30 ms.
      const overloaded =
        avg > (tier >= 3 ? 26 : 36) || p95 > (tier >= 3 ? 39 : 49);
      slow = overloaded ? slow + 1 : 0;
      stable = !loading && !overloaded ? stable + 1 : 0;
      if (!loading && !cooldown && avg < 20 && p95 < 26) {
        fast++;
        if (motion) moving++;
      } else {
        fast = moving = 0;
      }
      if (tier > 0 && (slow >= 2 || avg > 65)) {
        tier = avg > 65 ? Math.max(0, tier - 2) : tier - 1;
        // Avoid repeatedly enabling a costly pass when a device is borderline.
        cooldown = 60;
      } else if (
        tier < 4 &&
        fast >= (tier < 2 ? 8 : 14) &&
        (tier < 2 || moving >= 3)
      ) {
        tier++;
      } else return false;
      clear();
      return true;
    },
  };
}

const scales = {
  mobile: [0.62, 0.92, 1.2, 1.52, 1.85],
  desktop: [0.5, 0.65, 0.82, 1, 1.25],
};
const percentile95 = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
};

// Standalone entry point. Create once before surface allocation, then feed
// actual rendered frame timestamps. Each game owns its renderer and RAF loop.
export function createAdaptiveProfile({
  storageKey,
  onTier,
  takeMotionFrames,
  nav = globalThis.navigator ?? {},
  coarse = globalThis.matchMedia?.("(pointer:coarse)").matches ?? false,
  query = new URLSearchParams(globalThis.location?.search),
  document: page = globalThis.document,
  storage,
} = {}) {
  const mobile = mobileProfile(nav, coarse, query);
  const kind = mobile ? "mobile" : "desktop";
  const key = storageKey && storageKey + "." + kind;
  let saved;
  // Accessing localStorage itself can throw, e.g. in a sandboxed iframe.
  if (key)
    try {
      if (storage === undefined) storage = globalThis.localStorage;
      saved = storage?.getItem(key);
    } catch {}
  const initial = initialTier(nav, mobile, saved);
  const adaptive = adaptiveQuality(initial);
  const manual = { low: 0, normal: mobile ? 2 : 3, high: 4 };
  let tier = initial,
    mode = "auto",
    disposed = false;
  let previous = null,
    start = null,
    motion = 0,
    frames = [],
    history = [],
    busyFrames = 0;

  function resetWindow() {
    previous = start = null;
    motion = 0;
    frames = [];
    history = [];
    busyFrames = 0;
    adaptive.pause();
  }
  function change(next) {
    if (next === tier) return false;
    tier = next;
    onTier?.(tier);
    return true;
  }
  function setMode(next) {
    if (next !== "auto" && !Object.hasOwn(manual, next))
      throw new RangeError("Invalid quality mode");
    if (disposed || next === mode) return false;
    mode = next;
    adaptive.reset();
    resetWindow();
    return change(mode === "auto" ? initial : manual[mode]);
  }
  // Keep reporting actual presentation intervals at intentionally reduced
  // rates. Never learn device capacity from them or mix them into active p95.
  let wasPaced = false;
  function frame(now, { loading = false, moving = true, paced = false } = {}) {
    if (disposed || page?.hidden || !Number.isFinite(now)) return null;
    if (paced !== wasPaced) resetWindow();
    wasPaced = paced;
    if (previous !== null && (now < previous || now - previous > 1000))
      resetWindow();
    if (previous === null) {
      start = previous = now;
      takeMotionFrames?.(); // Drain stale motion after a pause or a manual switch.
      return null;
    }
    if (now === previous) return null;
    frames.push(now - previous);
    previous = now;
    if (moving) motion++;
    if (loading) busyFrames++;
    if (now - start < 550) return null;

    const avg = frames.reduce((sum, ms) => sum + ms, 0) / frames.length;
    const recentP95 = percentile95(frames);
    history = history.concat(frames).slice(-120);
    const p95 = percentile95(history);
    const active = (takeMotionFrames ? takeMotionFrames() : motion) >= 3;
    // Brief streaming requests during movement must not veto every promotion.
    const wasBusy = busyFrames >= frames.length / 4;
    start = now;
    frames = [];
    motion = 0;
    busyFrames = 0;
    let changed = false;
    if (mode === "auto" && !paced) {
      if (adaptive.sample(avg, recentP95, wasBusy, active))
        changed = change(adaptive.tier);
      const learned = adaptive.learned;
      if (key && learned !== null && saved !== learned) {
        saved = learned;
        try {
          storage?.setItem(key, learned);
        } catch {}
      }
    }
    return { tier, avg, p95, recentP95, changed };
  }
  page?.addEventListener("visibilitychange", resetWindow);
  return {
    mobile,
    initial,
    compact: mobile || initial < 2,
    forceWebGL: query.has("gl") || (mobile && !query.has("gpu")),
    get tier() {
      return tier;
    },
    get mode() {
      return mode;
    },
    get scale() {
      return scales[kind][tier];
    },
    dimensions(
      width,
      height,
      dpr = globalThis.devicePixelRatio || 1,
      { maxDpr = Infinity } = {},
    ) {
      const ratio = Math.min(
        maxDpr,
        pixelRatio(width, height, dpr, mobile, scales[kind][tier]),
      );
      return [
        Math.max(1, Math.round(width * ratio)),
        Math.max(1, Math.round(height * ratio)),
      ];
    },
    frame,
    setMode,
    pause: resetWindow,
    dispose() {
      if (disposed) return;
      disposed = true;
      page?.removeEventListener("visibilitychange", resetWindow);
      resetWindow();
    },
  };
}
