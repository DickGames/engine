/**
 * Minimal Spine JSON -> rig2d importer.
 *
 * Supported Spine JSON subset:
 * - `bones`: `name`, optional `parent`, `x`, `y`, `rotation` (degrees -> radians), `length`.
 * - `slots`: `name`, `bone`, optional default-skin attachment offset (`x`, `y`).
 * - `animations`:
 *   - `bones[name].rotate`: keyframes (`time` in s, `value` or `angle` in deg, setup-relative).
 *   - `bones[name].translate`: keyframes (`time` in s, `x`, `y`, setup-relative).
 *   - `bones[name].scale`: uniform keyframes only (`x` === `y`, default 1); maps to `length`
 *     as `setup.length * factor` (setup bone scale must stay 1). Stepped/linear/Bezier per key.
 *   - Curves per key (segment to the next key): omitted/`"linear"`, `"stepped"`, or a
 *     normalized cubic Bezier as `[cx1,cy1,cx2,cy2]` / `curve,c2,c3,c4` (cx in [0,1]).
 *   - `events`: `{ time, name }` (`time` in s -> ms), sorted by time then name.
 * - Output is validated through `importRig2d` (times in milliseconds, angles in radians).
 *
 * Curve baking (linear clip keys only):
 * - Stepped segments use a hold sample at `nextTime - STEPPED_EPS` so linear playback keeps
 *   the prior value until the next key; the next key time is exact (compatible representation).
 * - Bezier segments are adaptively subdivided until chord error in normalized curve space is
 *   ≤ `BEZIER_ERROR` (1e-4), or until `BEZIER_SAMPLE_CAP` (24) interior samples. Absolute
 *   channel error is then ≤ `|Δvalue| * BEZIER_ERROR` when under the cap. Keys stay finite.
 *
 * Explicitly rejected:
 * - Constraints (`ik`, `transform`, `path`, `physics`) at skeleton or animation level.
 * - Unknown / malformed curves (bad length, non-finite, cx outside [0,1], partial c2–c4).
 * - Non-default bone scale/shear/transform mode (`scaleX/Y !== 1`, `shearX/Y !== 0`, `transform !== "normal"`).
 * - Non-uniform `scale` (`x` !== `y`), negative scale factors, `shear`, `inherit`, `deform`, `slots`,
 *   `drawOrder`, and other unsupported animation timelines.
 */

import { importRig2d } from "./rig2d.mjs";

const DEG_TO_RAD = Math.PI / 180;
const CONSTRAINT_KEYS = ["ik", "transform", "path", "physics"];
const UNSUPPORTED_ANIM_KEYS = ["slots", "deform", "drawOrder", "draworder", "attachments"];

/** Hold sample offset (ms) so linear interpolation stays exact until the next key. */
const STEPPED_EPS = 1e-6;
/** Max |linearChordY - bezierY| in normalized [0,1] curve space before subdividing. */
const BEZIER_ERROR = 1e-4;
/** Max interior samples inserted per Bezier segment (endpoints always kept). */
const BEZIER_SAMPLE_CAP = 24;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function parseSource(source) {
  if (typeof source === "string") {
    try {
      return JSON.parse(source);
    } catch {
      throw new SyntaxError("Invalid Spine JSON");
    }
  }
  if (!isPlainObject(source)) throw new TypeError("Expected Spine asset object");
  return source;
}

function finiteOrZero(n, label) {
  if (n === undefined) return 0;
  if (typeof n !== "number" || !Number.isFinite(n))
    throw new TypeError("Expected finite " + label);
  return n;
}

function finiteOrOne(n, label) {
  if (n === undefined) return 1;
  if (typeof n !== "number" || !Number.isFinite(n))
    throw new TypeError("Expected finite " + label);
  return n;
}

function hasEntries(v) {
  if (v == null) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

function rejectConstraints(obj, scope) {
  for (const key of CONSTRAINT_KEYS) {
    if (hasEntries(obj[key]))
      throw new RangeError(`Unsupported Spine ${scope} constraint: ${key}`);
  }
}

function bezierComponent(p0, p1, p2, p3, u) {
  const t = 1 - u;
  return t * t * t * p0 + 3 * t * t * u * p1 + 3 * t * u * u * p2 + u * u * u * p3;
}

function bezierYAtX(cx1, cy1, cx2, cy2, x) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    if (bezierComponent(0, cx1, cx2, 1, mid) < x) lo = mid;
    else hi = mid;
  }
  const u = (lo + hi) * 0.5;
  return bezierComponent(0, cy1, cy2, 1, u);
}

function readBezierControls(cx1, cy1, cx2, cy2) {
  for (const n of [cx1, cy1, cx2, cy2]) {
    if (typeof n !== "number" || !Number.isFinite(n))
      throw new RangeError("Unsupported Spine curve: malformed bezier");
  }
  if (!(cx1 >= 0 && cx1 <= 1 && cx2 >= 0 && cx2 <= 1))
    throw new RangeError("Unsupported Spine curve: bezier cx out of range");
  return { type: "bezier", cx1, cy1, cx2, cy2 };
}

/**
 * Parse Spine keyframe curve. Curve on key i applies to the segment toward key i+1.
 * @returns {{type:"linear"}|{type:"stepped"}|{type:"bezier",cx1:number,cy1:number,cx2:number,cy2:number}}
 */
function parseCurve(key) {
  const hasSplit = "c2" in key || "c3" in key || "c4" in key;
  if (key.curve === undefined && !hasSplit) return { type: "linear" };
  if (key.curve === "linear") {
    if (hasSplit)
      throw new RangeError("Unsupported Spine curve: " + JSON.stringify(key.curve));
    return { type: "linear" };
  }
  if (key.curve === "stepped") {
    if (hasSplit)
      throw new RangeError("Unsupported Spine curve: " + JSON.stringify(key.curve));
    return { type: "stepped" };
  }
  if (Array.isArray(key.curve)) {
    if (hasSplit || key.curve.length !== 4)
      throw new RangeError(
        "Unsupported Spine curve: " + JSON.stringify(key.curve),
      );
    return readBezierControls(key.curve[0], key.curve[1], key.curve[2], key.curve[3]);
  }
  if (typeof key.curve === "number" || hasSplit) {
    if (
      typeof key.curve !== "number" ||
      !("c2" in key) ||
      !("c3" in key) ||
      !("c4" in key)
    ) {
      throw new RangeError(
        "Unsupported Spine curve: " + JSON.stringify(key.curve ?? "bezier"),
      );
    }
    return readBezierControls(key.curve, key.c2, key.c3, key.c4);
  }
  throw new RangeError(
    "Unsupported Spine curve: " + JSON.stringify(key.curve ?? "bezier"),
  );
}

function bakeBezierInteriors(t0, v0, t1, v1, curve, out) {
  if (!(t1 > t0)) return;
  const { cx1, cy1, cx2, cy2 } = curve;
  /** @type {Map<number, number>} */
  const interiors = new Map();

  function subdivide(x0, y0, x1, y1) {
    if (interiors.size >= BEZIER_SAMPLE_CAP) return;
    const mx = (x0 + x1) * 0.5;
    const yLin = (y0 + y1) * 0.5;
    const yTrue = bezierYAtX(cx1, cy1, cx2, cy2, mx);
    if (Math.abs(yTrue - yLin) <= BEZIER_ERROR) return;
    interiors.set(mx, yTrue);
    subdivide(x0, y0, mx, yTrue);
    subdivide(mx, yTrue, x1, y1);
  }

  subdivide(0, 0, 1, 1);
  const span = t1 - t0;
  const dv = v1 - v0;
  for (const x of [...interiors.keys()].sort((a, b) => a - b)) {
    out.push({ time: t0 + x * span, value: v0 + interiors.get(x) * dv });
  }
}

function bakeSegment(t0, v0, t1, v1, curve, out) {
  if (curve.type === "linear") return;
  if (curve.type === "stepped") {
    const hold = t1 - STEPPED_EPS;
    if (hold > t0) out.push({ time: hold, value: v0 });
    return;
  }
  bakeBezierInteriors(t0, v0, t1, v1, curve, out);
}

function defaultSkinAttachments(skins) {
  if (skins == null) return null;
  if (Array.isArray(skins)) {
    const skin = skins.find((s) => isPlainObject(s) && s.name === "default") ?? skins[0];
    return isPlainObject(skin) && isPlainObject(skin.attachments) ? skin.attachments : null;
  }
  if (isPlainObject(skins)) {
    const skin = skins.default ?? Object.values(skins)[0];
    return isPlainObject(skin) ? skin : null;
  }
  throw new TypeError("Expected skins array or object");
}

function convertBones(rawBones) {
  if (!Array.isArray(rawBones) || rawBones.length === 0)
    throw new TypeError("Expected non-empty bones array");
  const bones = [];
  const byId = new Map();
  for (const b of rawBones) {
    if (!isPlainObject(b)) throw new TypeError("Expected bone object");
    if (typeof b.name !== "string" || !b.name) throw new TypeError("Expected bone name");
    if (byId.has(b.name)) throw new RangeError("Duplicate bone name: " + b.name);
    if (b.parent != null && typeof b.parent !== "string")
      throw new TypeError("Expected parent name string");
    if (b.scaleX !== undefined && b.scaleX !== 1)
      throw new RangeError("Unsupported Spine bone scale");
    if (b.scaleY !== undefined && b.scaleY !== 1)
      throw new RangeError("Unsupported Spine bone scale");
    if (b.shearX !== undefined && b.shearX !== 0)
      throw new RangeError("Unsupported Spine bone shear");
    if (b.shearY !== undefined && b.shearY !== 0)
      throw new RangeError("Unsupported Spine bone shear");
    if (b.transform !== undefined && b.transform !== "normal")
      throw new RangeError("Unsupported Spine bone transform mode: " + b.transform);

    const bone = {
      id: b.name,
      parent: b.parent ?? null,
      x: finiteOrZero(b.x, "bone.x"),
      y: finiteOrZero(b.y, "bone.y"),
      angle: finiteOrZero(b.rotation, "bone.rotation") * DEG_TO_RAD,
      length: finiteOrZero(b.length, "bone.length"),
    };
    bones.push(bone);
    byId.set(bone.id, bone);
  }
  return { bones, byId };
}

function convertSlots(rawSlots, skins) {
  if (rawSlots == null) return [];
  if (!Array.isArray(rawSlots)) throw new TypeError("Expected slots array");
  const skinAttachments = defaultSkinAttachments(skins);
  return rawSlots.map((s) => {
    if (!isPlainObject(s)) throw new TypeError("Expected slot object");
    if (typeof s.name !== "string" || !s.name) throw new TypeError("Expected slot name");
    const att =
      typeof s.attachment === "string" &&
      skinAttachments &&
      isPlainObject(skinAttachments[s.name]) &&
      isPlainObject(skinAttachments[s.name][s.attachment])
        ? skinAttachments[s.name][s.attachment]
        : null;
    return {
      id: s.name,
      bone: s.bone,
      x: finiteOrZero(att?.x, "attachment.x"),
      y: finiteOrZero(att?.y, "attachment.y"),
    };
  });
}

function sampleChannel(points, time) {
  if (time <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (time >= last.time) return last.value;
  let i = 1;
  while (i < points.length && points[i].time < time) i++;
  if (points[i].time === time) return points[i].value;
  const a = points[i - 1];
  const b = points[i];
  const u = (time - a.time) / (b.time - a.time);
  return a.value + (b.value - a.value) * u;
}

function bakeChannelPoints(rawPts) {
  rawPts.sort((a, b) => a.time - b.time);
  /** @type {{time:number, value:number}[]} */
  const pts = [];
  for (let i = 0; i < rawPts.length; i++) {
    const cur = rawPts[i];
    pts.push({ time: cur.time, value: cur.value });
    if (i + 1 >= rawPts.length) continue;
    const next = rawPts[i + 1];
    bakeSegment(cur.time, cur.value, next.time, next.value, cur.curve, pts);
  }
  pts.sort((a, b) => a.time - b.time);
  return pts;
}

function convertAnimation(rawAnim, bonesById) {
  if (!isPlainObject(rawAnim)) throw new TypeError("Expected animation object");
  rejectConstraints(rawAnim, "animation");
  for (const key of UNSUPPORTED_ANIM_KEYS) {
    if (hasEntries(rawAnim[key]))
      throw new RangeError("Unsupported Spine animation timeline: " + key);
  }

  /** @type {Map<string, {time:number, value:number}[]>} */
  const channels = new Map();
  const timeSet = new Set();
  let duration = 0;

  function commitChannel(prop, pts) {
    channels.set(prop, pts);
    for (const p of pts) {
      timeSet.add(p.time);
      if (p.time > duration) duration = p.time;
    }
  }

  if (rawAnim.bones != null) {
    if (!isPlainObject(rawAnim.bones)) throw new TypeError("Expected animation bones object");
    for (const [boneId, timelines] of Object.entries(rawAnim.bones)) {
      const setup = bonesById.get(boneId);
      if (!setup) throw new RangeError("Unknown bone in animation: " + boneId);
      if (!isPlainObject(timelines)) throw new TypeError("Expected bone timelines object");

      for (const [channel, keys] of Object.entries(timelines)) {
        if (!hasEntries(keys)) continue;
        if (
          channel !== "rotate" &&
          channel !== "translate" &&
          channel !== "scale"
        )
          throw new RangeError("Unsupported Spine bone timeline: " + channel);
        if (!Array.isArray(keys))
          throw new TypeError(`Expected ${channel} timeline array`);

        if (channel === "rotate") {
          const raw = keys.map((k) => {
            if (!isPlainObject(k)) throw new TypeError("Expected rotate keyframe");
            const curve = parseCurve(k);
            const tSec = finiteOrZero(k.time, "key time");
            if (tSec < 0) throw new RangeError("Expected non-negative key time");
            const time = tSec * 1000;
            const rawDeg = k.value !== undefined ? k.value : k.angle;
            const deltaDeg = finiteOrZero(rawDeg, "rotate angle");
            return {
              time,
              value: setup.angle + deltaDeg * DEG_TO_RAD,
              curve,
            };
          });
          commitChannel(`${boneId}.angle`, bakeChannelPoints(raw));
        } else if (channel === "translate") {
          const rawX = [];
          const rawY = [];
          for (const k of keys) {
            if (!isPlainObject(k)) throw new TypeError("Expected translate keyframe");
            const curve = parseCurve(k);
            const tSec = finiteOrZero(k.time, "key time");
            if (tSec < 0) throw new RangeError("Expected non-negative key time");
            const time = tSec * 1000;
            const dx = finiteOrZero(k.x, "translate.x");
            const dy = finiteOrZero(k.y, "translate.y");
            rawX.push({ time, value: setup.x + dx, curve });
            rawY.push({ time, value: setup.y + dy, curve });
          }
          commitChannel(`${boneId}.x`, bakeChannelPoints(rawX));
          commitChannel(`${boneId}.y`, bakeChannelPoints(rawY));
        } else {
          const raw = keys.map((k) => {
            if (!isPlainObject(k)) throw new TypeError("Expected scale keyframe");
            const curve = parseCurve(k);
            const tSec = finiteOrZero(k.time, "key time");
            if (tSec < 0) throw new RangeError("Expected non-negative key time");
            const time = tSec * 1000;
            const sx = finiteOrOne(k.x, "scale.x");
            const sy = finiteOrOne(k.y, "scale.y");
            if (sx !== sy)
              throw new RangeError(
                "Unsupported Spine bone scale timeline: non-uniform x/y",
              );
            if (sx < 0)
              throw new RangeError("Unsupported Spine bone scale timeline: negative factor");
            return { time, value: setup.length * sx, curve };
          });
          commitChannel(`${boneId}.length`, bakeChannelPoints(raw));
        }
      }
    }
  }

  const events = [];
  if (rawAnim.events != null) {
    if (!Array.isArray(rawAnim.events)) throw new TypeError("Expected animation events array");
    for (const e of rawAnim.events) {
      if (!isPlainObject(e)) throw new TypeError("Expected animation event object");
      const tSec = finiteOrZero(e.time, "event time");
      if (tSec < 0) throw new RangeError("Expected non-negative event time");
      if (typeof e.name !== "string" || !e.name) throw new TypeError("Expected event name");
      const time = tSec * 1000;
      if (time > duration) duration = time;
      events.push({ time, name: e.name });
    }
  }
  events.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));

  const times = [...timeSet].sort((a, b) => a - b);
  const keys = times.map((time) => {
    const values = {};
    for (const [prop, pts] of channels) values[prop] = sampleChannel(pts, time);
    return { time, values };
  });

  return { duration, loop: false, keys, events };
}

/**
 * Import a Spine JSON skeletal asset (object or JSON string) into validated `rig2d` data.
 * @param {string | object} source
 * @returns {{bones:object[], slots:object[], mesh:object[][], clips:object, initial:string}}
 */
export function importSpine2d(source) {
  const doc = parseSource(source);
  rejectConstraints(doc, "skeleton");
  const { bones, byId } = convertBones(doc.bones);
  const slots = convertSlots(doc.slots, doc.skins);

  if (!isPlainObject(doc.animations))
    throw new TypeError("Expected animations object");
  const clipNames = Object.keys(doc.animations);
  if (clipNames.length === 0)
    throw new RangeError("Expected at least one animation");

  const clips = {};
  for (const name of clipNames) {
    clips[name] = convertAnimation(doc.animations[name], byId);
  }

  return importRig2d({
    bones,
    slots,
    mesh: [],
    clips,
    initial: clipNames[0],
  });
}
