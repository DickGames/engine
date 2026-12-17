import { createRig } from "../web/2d/rig.mjs";
import { createAnimationGraph } from "../web/2d/animation-graph.mjs";

const BONE_PROPS = new Set(["x", "y", "angle", "length"]);

function parseSource(source) {
  if (typeof source === "string") {
    try {
      return JSON.parse(source);
    } catch {
      throw new SyntaxError("Invalid rig JSON");
    }
  }
  if (!source || typeof source !== "object" || Array.isArray(source))
    throw new TypeError("Expected rig asset object");
  return source;
}

function finite(n, label) {
  if (typeof n !== "number" || !Number.isFinite(n))
    throw new TypeError("Expected finite " + label);
  return n;
}

function poseTarget(key, boneIds) {
  if (typeof key !== "string" || !key) throw new TypeError("Expected pose key");
  const dot = key.indexOf(".");
  const id = dot < 0 ? key : key.slice(0, dot);
  const prop = dot < 0 ? "angle" : key.slice(dot + 1);
  if (!boneIds.has(id)) throw new RangeError("Unknown bone in pose: " + id);
  if (!BONE_PROPS.has(prop)) throw new RangeError("Unknown bone property: " + prop);
  return { id, prop };
}

function cloneBones(bones) {
  if (!Array.isArray(bones)) throw new TypeError("Expected bones array");
  createRig(bones);
  return bones.map((b) => ({
    id: b.id,
    parent: b.parent == null ? null : b.parent,
    x: b.x,
    y: b.y,
    angle: b.angle,
    length: b.length,
  }));
}

function cloneSlots(slots, boneIds, rig) {
  if (slots == null) return [];
  if (!Array.isArray(slots)) throw new TypeError("Expected slots array");
  const out = [];
  const seen = new Set();
  for (const s of slots) {
    if (!s || typeof s !== "object" || Array.isArray(s))
      throw new TypeError("Expected slot object");
    const { id, bone, x, y } = s;
    if (typeof id !== "string" || !id) throw new TypeError("Expected slot id");
    if (seen.has(id)) throw new RangeError("Duplicate slot id");
    seen.add(id);
    if (typeof bone !== "string" || !boneIds.has(bone))
      throw new RangeError("Unknown slot bone: " + bone);
    const sx = finite(x, "slot.x");
    const sy = finite(y, "slot.y");
    rig.attach(bone, sx, sy);
    out.push({ id, bone, x: sx, y: sy });
  }
  return out;
}

function cloneMesh(mesh, rig) {
  if (mesh == null) return [];
  if (!Array.isArray(mesh)) throw new TypeError("Expected mesh array");
  const verts = mesh.map((infl, i) => {
    if (!Array.isArray(infl) || !infl.length)
      throw new TypeError("Expected influence list at " + i);
    return infl.map((inf) => {
      if (!inf || typeof inf !== "object" || Array.isArray(inf))
        throw new TypeError("Expected influence");
      return {
        bone: inf.bone,
        x: finite(inf.x, "influence.x"),
        y: finite(inf.y, "influence.y"),
        weight: finite(inf.weight, "influence.weight"),
      };
    });
  });
  rig.skin(verts);
  return verts;
}

function cloneClips(clips, boneIds) {
  if (!clips || typeof clips !== "object" || Array.isArray(clips))
    throw new TypeError("Expected clips object");
  const out = {};
  for (const [name, raw] of Object.entries(clips)) {
    if (typeof name !== "string" || !name) throw new TypeError("Expected clip name");
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new TypeError("Expected clip object");
    const duration = finite(raw.duration, "duration");
    if (duration < 0) throw new RangeError("Expected non-negative duration");
    const keys = Array.isArray(raw.keys) ? raw.keys : [];
    const events = Array.isArray(raw.events) ? raw.events : [];
    const clonedKeys = keys.map((k) => {
      if (!k || typeof k !== "object" || Array.isArray(k))
        throw new TypeError("Expected keyframe");
      const time = finite(k.time, "key time");
      if (time < 0) throw new RangeError("Expected non-negative key time");
      if (!k.values || typeof k.values !== "object" || Array.isArray(k.values))
        throw new TypeError("Expected key values");
      const values = {};
      for (const [key, val] of Object.entries(k.values)) {
        poseTarget(key, boneIds);
        values[key] = finite(val, "pose value");
      }
      return { time, values };
    });
    clonedKeys.sort((a, b) => a.time - b.time);
    const clonedEvents = events.map((e) => {
      if (!e || typeof e !== "object" || Array.isArray(e))
        throw new TypeError("Expected event");
      const time = finite(e.time, "event time");
      if (time < 0) throw new RangeError("Expected non-negative event time");
      if (typeof e.name !== "string" || !e.name)
        throw new TypeError("Expected event name");
      return { time, name: e.name };
    });
    clonedEvents.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));
    out[name] = { duration, loop: !!raw.loop, keys: clonedKeys, events: clonedEvents };
  }
  return out;
}

/** Apply flat pose keys (`bone` or `bone.prop`) from createAnimationGraph onto a rig. */
export function applyRigPose(rig, pose) {
  if (!rig || typeof rig.set !== "function") throw new TypeError("Expected rig");
  if (!pose || typeof pose !== "object" || Array.isArray(pose))
    throw new TypeError("Expected pose object");
  for (const [key, val] of Object.entries(pose)) {
    if (typeof val !== "number" || !Number.isFinite(val)) continue;
    const dot = key.indexOf(".");
    const id = dot < 0 ? key : key.slice(0, dot);
    const prop = dot < 0 ? "angle" : key.slice(dot + 1);
    rig.set(id, { [prop]: val });
  }
}

/**
 * Import one JSON skeletal asset for web/2d/rig + animation-graph.
 * Validates bones, pose bone refs, attachment slots, mesh weights, and clips.
 * @returns {{bones:object[], slots:object[], mesh:object[][], clips:object, initial:string}}
 */
export function importRig2d(source) {
  const doc = parseSource(source);
  const bones = cloneBones(doc.bones);
  const boneIds = new Set(bones.map((b) => b.id));
  const rig = createRig(bones);
  const slots = cloneSlots(doc.slots, boneIds, rig);
  const mesh = cloneMesh(doc.mesh, rig);
  const clips = cloneClips(doc.clips, boneIds);
  if (typeof doc.initial !== "string" || !doc.initial)
    throw new TypeError("Expected initial clip name");
  createAnimationGraph(clips, doc.initial);
  return { bones, slots, mesh, clips, initial: doc.initial };
}
