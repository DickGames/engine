// Pure comparison of host-supplied resource lifetime snapshots. No IO.
import { idDiff, orphanedIds, sortedIds, transfers } from "./snapshot-diff.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function requireString(value, label) {
  if (typeof value !== "string" || !value)
    throw Error("Expected non-empty string " + label);
  return value;
}

function parseSnapshot(snapshot, label) {
  if (!object(snapshot)) throw Error("Expected " + label + " object");
  if (!Array.isArray(snapshot.owners))
    throw Error("Expected " + label + ".owners array");
  if (!Array.isArray(snapshot.resources))
    throw Error("Expected " + label + ".resources array");
  if (!Array.isArray(snapshot.subscriptions))
    throw Error("Expected " + label + ".subscriptions array");

  const ownerSet = new Set();
  for (let i = 0; i < snapshot.owners.length; i++) {
    const id = snapshot.owners[i];
    if (typeof id !== "string" || !id)
      throw Error("Expected non-empty string " + label + ".owners");
    if (ownerSet.has(id)) throw Error("Duplicate owner id " + id);
    ownerSet.add(id);
  }

  const resources = new Map();
  for (let i = 0; i < snapshot.resources.length; i++) {
    const row = snapshot.resources[i];
    if (!object(row)) throw Error("Expected " + label + ".resources object");
    const id = requireString(row.id, label + ".resources.id");
    const owner = requireString(row.owner, label + ".resources.owner");
    if (!Number.isSafeInteger(row.bytes) || row.bytes < 0)
      throw Error("Expected non-negative integer bytes for " + id);
    if (resources.has(id)) throw Error("Duplicate resource id " + id);
    resources.set(id, { id, owner, bytes: row.bytes });
  }

  const subscriptions = new Map();
  for (let i = 0; i < snapshot.subscriptions.length; i++) {
    const row = snapshot.subscriptions[i];
    if (!object(row)) throw Error("Expected " + label + ".subscriptions object");
    const id = requireString(row.id, label + ".subscriptions.id");
    const owner = requireString(row.owner, label + ".subscriptions.owner");
    const event = requireString(row.event, label + ".subscriptions.event");
    if (subscriptions.has(id)) throw Error("Duplicate subscription id " + id);
    subscriptions.set(id, { id, owner, event });
  }

  return { ownerSet, resources, subscriptions };
}

function retainedBytes(before, after) {
  const totals = new Map();
  for (const [id, row] of after) {
    if (!before.has(id)) continue;
    totals.set(row.owner, (totals.get(row.owner) ?? 0) + row.bytes);
  }
  const out = {};
  for (const owner of sortedIds(totals.keys())) out[owner] = totals.get(owner);
  return out;
}

/** Compare lifetime snapshots from a scene host after a zone unload. */
export function inspectLifetime(before, after) {
  const a = parseSnapshot(before, "before");
  const b = parseSnapshot(after, "after");
  const resources = idDiff(a.resources, b.resources);
  const subscriptions = idDiff(a.subscriptions, b.subscriptions);
  return {
    released: {
      resources: resources.removed,
      subscriptions: subscriptions.removed,
    },
    created: {
      resources: resources.added,
      subscriptions: subscriptions.added,
    },
    retainedBytes: retainedBytes(a.resources, b.resources),
    orphaned: {
      resources: orphanedIds(b.resources, b.ownerSet),
      subscriptions: orphanedIds(b.subscriptions, b.ownerSet),
    },
    transfers: {
      resources: transfers(a.resources, b.resources),
      subscriptions: transfers(a.subscriptions, b.subscriptions),
    },
  };
}
