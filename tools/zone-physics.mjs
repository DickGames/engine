// Pure comparison of host-supplied body snapshots. No IO.
import { idDiff, orphanedIds, sortedIds, transfers } from "./snapshot-diff.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function requireString(value, label) {
  if (typeof value !== "string" || !value)
    throw Error("Expected non-empty string " + label);
  return value;
}

function requireBoolean(value, label) {
  if (typeof value !== "boolean") throw Error("Expected boolean " + label);
  return value;
}

/** Accept a present vec3; known zeros are valid. Missing or wrong shape rejects. */
function requireVec3(value, label, issues) {
  if (!Array.isArray(value) || value.length !== 3)
    throw Error("Expected vec3 " + label);
  let finite = true;
  for (let i = 0; i < 3; i++) {
    const n = value[i];
    // Distinguish known zero (number 0) from missing / non-number slots.
    if (typeof n !== "number" || !Number.isFinite(n)) {
      issues.push("non-finite " + label + "[" + i + "]");
      finite = false;
    }
  }
  return {
    x: value[0],
    y: value[1],
    z: value[2],
    finite,
  };
}

function parseSnapshot(snapshot, label) {
  if (!object(snapshot)) throw Error("Expected " + label + " object");
  if (!Array.isArray(snapshot.owners))
    throw Error("Expected " + label + ".owners array");
  if (!Array.isArray(snapshot.bodies))
    throw Error("Expected " + label + ".bodies array");

  const issues = [];
  const ownerSet = new Set();
  for (let i = 0; i < snapshot.owners.length; i++) {
    const id = snapshot.owners[i];
    if (typeof id !== "string" || !id)
      throw Error("Expected non-empty string " + label + ".owners");
    if (ownerSet.has(id)) throw Error("Duplicate owner id " + id);
    ownerSet.add(id);
  }

  const bodies = new Map();
  for (let i = 0; i < snapshot.bodies.length; i++) {
    const row = snapshot.bodies[i];
    const path = label + ".bodies[" + i + "]";
    if (!object(row)) throw Error("Expected " + path + " object");
    if (!("id" in row)) throw Error("Expected " + path + ".id");
    if (!("owner" in row)) throw Error("Expected " + path + ".owner");
    if (!("position" in row)) throw Error("Expected " + path + ".position");
    if (!("velocity" in row)) throw Error("Expected " + path + ".velocity");

    const id = requireString(row.id, path + ".id");
    const owner = requireString(row.owner, path + ".owner");
    const position = requireVec3(row.position, path + ".position", issues);
    const velocity = requireVec3(row.velocity, path + ".velocity", issues);
    if (bodies.has(id)) throw Error("Duplicate body id " + id);

    const speed = velocity.finite
      ? Math.hypot(velocity.x, velocity.y, velocity.z)
      : null;
    const entry = { id, owner, position, velocity, speed };
    // Sleeping is optional: runtime often omits it. Validate when supplied; never invent.
    if ("sleeping" in row) {
      entry.sleeping = requireBoolean(row.sleeping, path + ".sleeping");
    }
    bodies.set(id, entry);
  }

  return { ownerSet, bodies, issues };
}

function maxSpeedId(bodies) {
  let bestId = null;
  let bestSpeed = -Infinity;
  for (const id of sortedIds(bodies.keys())) {
    const speed = bodies.get(id).speed;
    if (speed === null) continue;
    if (speed > bestSpeed) {
      bestSpeed = speed;
      bestId = id;
    }
  }
  return bestId;
}

/** Compare body snapshots from a scene host around a zone change. */
export function inspectBodyChanges(before, after) {
  const a = parseSnapshot(before, "before");
  const b = parseSnapshot(after, "after");
  const diff = idDiff(a.bodies, b.bodies);
  return {
    added: diff.added,
    removed: diff.removed,
    transferred: transfers(a.bodies, b.bodies),
    maxSpeedId: maxSpeedId(b.bodies),
    orphaned: orphanedIds(b.bodies, b.ownerSet),
    issues: [...a.issues, ...b.issues],
  };
}
