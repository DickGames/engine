export const SNAPSHOT_VERSION = 1;

export const CUSTODY_ERROR_CODES = Object.freeze({
  INVALID_INPUT: "INVALID_INPUT",
  INVALID_SNAPSHOT: "INVALID_SNAPSHOT",
  ALREADY_EXISTS: "ALREADY_EXISTS",
  NOT_FOUND: "NOT_FOUND",
  INVALID_HOLDER: "INVALID_HOLDER",
  INVALID_QUANTITY: "INVALID_QUANTITY",
  UNAUTHORIZED: "UNAUTHORIZED",
  OWNERSHIP_MISMATCH: "OWNERSHIP_MISMATCH",
  STALE_REVISION: "STALE_REVISION",
  DUPLICATE_REQUEST: "DUPLICATE_REQUEST",
  ALREADY_RESERVED: "ALREADY_RESERVED",
  RESERVED: "RESERVED",
  INVALID_RESERVATION: "INVALID_RESERVATION",
  CYCLE_DETECTED: "CYCLE_DETECTED",
  CAPACITY_EXCEEDED: "CAPACITY_EXCEEDED",
  STACK_INCOMPATIBLE: "STACK_INCOMPATIBLE",
});

const WEIGHT_EPSILON = 1e-9;

export class CustodyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CustodyError";
    this.code = code;
  }
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isNonNegInt(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPosInt(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isNonNegFinite(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function normalizeJsonValue(value, path = "meta") {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, `${path} contains non-finite number`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((entry, idx) => normalizeJsonValue(entry, `${path}[${idx}]`));
  }
  if (isPlainObject(value)) {
    const out = {};
    const keys = Object.keys(value).sort(cmpStr);
    for (const key of keys) {
      if (value[key] === undefined) {
        throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, `${path}.${key} cannot be undefined`);
      }
      out[key] = normalizeJsonValue(value[key], `${path}.${key}`);
    }
    return out;
  }
  throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, `${path} must be JSON-serializable`);
}

function normalizeMeta(meta) {
  if (meta === undefined || meta === null) {
    return null;
  }
  if (!isPlainObject(meta)) {
    throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, "meta must be a plain object or null");
  }
  return normalizeJsonValue(meta, "meta");
}

function normalizeCapacity(input, label, defaultMaxSlots = null) {
  if (input === undefined || input === null) {
    return { maxWeight: null, maxSlots: defaultMaxSlots };
  }
  if (!isPlainObject(input)) {
    throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, `${label} must be an object`);
  }
  let maxWeight = null;
  if (input.maxWeight !== undefined && input.maxWeight !== null) {
    if (!isNonNegFinite(input.maxWeight)) {
      throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, `${label}.maxWeight must be a non-negative finite number or null`);
    }
    maxWeight = input.maxWeight === 0 ? 0 : input.maxWeight;
  }
  let maxSlots = defaultMaxSlots;
  if (input.maxSlots !== undefined) {
    if (input.maxSlots === null) {
      maxSlots = null;
    } else if (!isNonNegInt(input.maxSlots)) {
      throw new CustodyError(CUSTODY_ERROR_CODES.INVALID_INPUT, `${label}.maxSlots must be a non-negative integer or null`);
    } else {
      maxSlots = input.maxSlots;
    }
  }
  return { maxWeight, maxSlots };
}

function normalizeHolder(holder) {
  if (!isPlainObject(holder) || !isNonEmptyString(holder.kind)) {
    return null;
  }
  if (holder.kind === "ground") {
    if (!isNonEmptyString(holder.locationId)) {
      return null;
    }
    return { kind: "ground", locationId: holder.locationId };
  }
  if (holder.kind === "hand") {
    if (!isNonEmptyString(holder.actorId) || !isNonEmptyString(holder.hand)) {
      return null;
    }
    return { kind: "hand", actorId: holder.actorId, hand: holder.hand };
  }
  if (holder.kind === "bag") {
    if (!isNonEmptyString(holder.bagId)) {
      return null;
    }
    return { kind: "bag", bagId: holder.bagId };
  }
  return null;
}

function sameHolder(a, b) {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === "ground") {
    return a.locationId === b.locationId;
  }
  if (a.kind === "hand") {
    return a.actorId === b.actorId && a.hand === b.hand;
  }
  return a.bagId === b.bagId;
}

function holderKey(holder) {
  if (holder.kind === "ground") {
    return `ground:${holder.locationId}`;
  }
  if (holder.kind === "hand") {
    return JSON.stringify(["hand", holder.actorId, holder.hand]);
  }
  return `bag:${holder.bagId}`;
}

function cloneHolder(holder) {
  if (holder.kind === "ground") {
    return { kind: "ground", locationId: holder.locationId };
  }
  if (holder.kind === "hand") {
    return { kind: "hand", actorId: holder.actorId, hand: holder.hand };
  }
  return { kind: "bag", bagId: holder.bagId };
}

function cloneBag(bag) {
  return bag === null ? null : { maxWeight: bag.maxWeight, maxSlots: bag.maxSlots };
}

function cloneItem(item) {
  return {
    instanceId: item.instanceId,
    defId: item.defId,
    quantity: item.quantity,
    maxStack: item.maxStack,
    unitWeight: item.unitWeight,
    bag: cloneBag(item.bag),
    holder: cloneHolder(item.holder),
    ownerId: item.ownerId,
    revision: item.revision,
    meta: item.meta === null ? null : normalizeJsonValue(item.meta, "meta"),
  };
}

function cloneLocation(loc) {
  return {
    id: loc.id,
    maxWeight: loc.maxWeight,
    maxSlots: loc.maxSlots,
  };
}

function cloneActor(actor) {
  const hands = Object.create(null);
  for (const handName of Object.keys(actor.hands).sort(cmpStr)) {
    const cap = actor.hands[handName];
    hands[handName] = { maxWeight: cap.maxWeight, maxSlots: cap.maxSlots };
  }
  return {
    id: actor.id,
    locationId: actor.locationId,
    hands,
  };
}

function cloneReservation(res) {
  return {
    token: res.token,
    itemId: res.itemId,
    actorId: res.actorId,
    itemRevision: res.itemRevision,
    createdAtRevision: res.createdAtRevision,
  };
}

function createEmptyState() {
  return {
    revision: 0,
    nextItemSeq: 1,
    nextReservationSeq: 1,
    locations: new Map(),
    actors: new Map(),
    items: new Map(),
    reservations: new Map(),
    itemReservations: new Map(),
    processedRequests: new Set(),
  };
}

function fail(code, message) {
  return { ok: false, code, message };
}

function holderExists(state, holder) {
  if (holder.kind === "ground") {
    return state.locations.has(holder.locationId);
  }
  if (holder.kind === "hand") {
    const actor = state.actors.get(holder.actorId);
    return actor !== undefined && Object.prototype.hasOwnProperty.call(actor.hands, holder.hand);
  }
  const bagItem = state.items.get(holder.bagId);
  return bagItem !== undefined && bagItem.bag !== null;
}

function getHolderCapacity(state, holder) {
  if (holder.kind === "ground") {
    const loc = state.locations.get(holder.locationId);
    return loc ? { maxWeight: loc.maxWeight, maxSlots: loc.maxSlots } : null;
  }
  if (holder.kind === "hand") {
    const actor = state.actors.get(holder.actorId);
    if (!actor || !Object.prototype.hasOwnProperty.call(actor.hands, holder.hand)) {
      return null;
    }
    return actor.hands[holder.hand];
  }
  const bagItem = state.items.get(holder.bagId);
  return bagItem && bagItem.bag ? bagItem.bag : null;
}

function getRootHolder(state, holder) {
  const visited = new Set();
  let cur = holder;
  while (cur.kind === "bag") {
    if (visited.has(cur.bagId)) {
      return { ok: false, code: CUSTODY_ERROR_CODES.CYCLE_DETECTED, message: `Cycle detected at bag "${cur.bagId}"` };
    }
    visited.add(cur.bagId);
    const bagItem = state.items.get(cur.bagId);
    if (!bagItem || bagItem.bag === null) {
      return { ok: false, code: CUSTODY_ERROR_CODES.INVALID_HOLDER, message: `Invalid bag holder "${cur.bagId}"` };
    }
    cur = bagItem.holder;
  }
  if (!holderExists(state, cur)) {
    return { ok: false, code: CUSTODY_ERROR_CODES.INVALID_HOLDER, message: "Root holder does not exist" };
  }
  return { ok: true, root: cur, visited };
}

function getRootActorId(state, holder) {
  const res = getRootHolder(state, holder);
  if (!res.ok) {
    return null;
  }
  return res.root.kind === "hand" ? res.root.actorId : null;
}

function getAncestorHolders(state, holder) {
  const chain = [];
  const visited = new Set();
  let cur = holder;
  while (true) {
    chain.push(cur);
    if (cur.kind !== "bag") {
      break;
    }
    if (visited.has(cur.bagId)) {
      return null;
    }
    visited.add(cur.bagId);
    const bagItem = state.items.get(cur.bagId);
    if (!bagItem || bagItem.bag === null) {
      return null;
    }
    cur = bagItem.holder;
  }
  return chain;
}

function computeChildrenMap(state) {
  const children = new Map();
  for (const item of state.items.values()) {
    const key = holderKey(item.holder);
    let list = children.get(key);
    if (!list) {
      list = [];
      children.set(key, list);
    }
    list.push(item);
  }
  return children;
}

function computeItemWeightMemo(item, childrenMap, memo, visiting) {
  if (memo.has(item.instanceId)) {
    return memo.get(item.instanceId);
  }
  if (visiting.has(item.instanceId)) {
    throw new CustodyError(CUSTODY_ERROR_CODES.CYCLE_DETECTED, `Cycle detected at item "${item.instanceId}"`);
  }
  visiting.add(item.instanceId);
  let total = item.unitWeight * item.quantity;
  if (item.bag !== null) {
    const kids = childrenMap.get(`bag:${item.instanceId}`) || [];
    for (const kid of kids) {
      total += computeItemWeightMemo(kid, childrenMap, memo, visiting);
    }
  }
  visiting.delete(item.instanceId);
  memo.set(item.instanceId, total);
  return total;
}

function computeHolderContentsWeight(state, holder, childrenMap = computeChildrenMap(state), memo = new Map()) {
  const kids = childrenMap.get(holderKey(holder)) || [];
  let sum = 0;
  for (const kid of kids) {
    sum += computeItemWeightMemo(kid, childrenMap, memo, new Set());
  }
  return sum;
}

function computeHolderSlotCount(state, holder, childrenMap = computeChildrenMap(state)) {
  const kids = childrenMap.get(holderKey(holder));
  return kids ? kids.length : 0;
}

function collectSubtreeItemIds(state, rootItemId, childrenMap = computeChildrenMap(state)) {
  const result = [];
  const stack = [rootItemId];
  const seen = new Set();
  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(id);
    const kids = childrenMap.get(`bag:${id}`) || [];
    for (const kid of kids) {
      stack.push(kid.instanceId);
    }
  }
  return result;
}

function validateEntireState(state) {
  for (const actor of state.actors.values()) {
    if (actor.locationId !== null && !state.locations.has(actor.locationId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Actor "${actor.id}" references missing location "${actor.locationId}"`);
    }
  }

  for (const item of state.items.values()) {
    if (!holderExists(state, item.holder)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, `Item "${item.instanceId}" has invalid holder`);
    }
    if (item.ownerId !== null && !state.actors.has(item.ownerId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Item "${item.instanceId}" references missing owner "${item.ownerId}"`);
    }
    const rootRes = getRootHolder(state, item.holder);
    if (!rootRes.ok) {
      return rootRes;
    }
    if (rootRes.visited.has(item.instanceId)) {
      return fail(CUSTODY_ERROR_CODES.CYCLE_DETECTED, `Cycle detected involving item "${item.instanceId}"`);
    }
  }

  const childrenMap = computeChildrenMap(state);
  const memo = new Map();

  for (const loc of state.locations.values()) {
    const holder = { kind: "ground", locationId: loc.id };
    const slots = computeHolderSlotCount(state, holder, childrenMap);
    if (loc.maxSlots !== null && slots > loc.maxSlots) {
      return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Location "${loc.id}" exceeds maxSlots (${slots} > ${loc.maxSlots})`);
    }
    const weight = computeHolderContentsWeight(state, holder, childrenMap, memo);
    if (loc.maxWeight !== null && weight > loc.maxWeight + WEIGHT_EPSILON) {
      return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Location "${loc.id}" exceeds maxWeight`);
    }
  }

  for (const actor of state.actors.values()) {
    for (const handName of Object.keys(actor.hands)) {
      const cap = actor.hands[handName];
      const holder = { kind: "hand", actorId: actor.id, hand: handName };
      const slots = computeHolderSlotCount(state, holder, childrenMap);
      if (cap.maxSlots !== null && slots > cap.maxSlots) {
        return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Hand "${actor.id}.${handName}" exceeds maxSlots`);
      }
      const weight = computeHolderContentsWeight(state, holder, childrenMap, memo);
      if (cap.maxWeight !== null && weight > cap.maxWeight + WEIGHT_EPSILON) {
        return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Hand "${actor.id}.${handName}" exceeds maxWeight`);
      }
    }
  }

  for (const item of state.items.values()) {
    if (item.bag === null) {
      continue;
    }
    const holder = { kind: "bag", bagId: item.instanceId };
    const slots = computeHolderSlotCount(state, holder, childrenMap);
    if (item.bag.maxSlots !== null && slots > item.bag.maxSlots) {
      return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Bag "${item.instanceId}" exceeds maxSlots`);
    }
    const weight = computeHolderContentsWeight(state, holder, childrenMap, memo);
    if (item.bag.maxWeight !== null && weight > item.bag.maxWeight + WEIGHT_EPSILON) {
      return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Bag "${item.instanceId}" exceeds maxWeight`);
    }
  }

  for (const res of state.reservations.values()) {
    const item = state.items.get(res.itemId);
    if (!item) {
      return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Reservation "${res.token}" references missing item "${res.itemId}"`);
    }
    if (!state.actors.has(res.actorId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Reservation "${res.token}" references missing actor "${res.actorId}"`);
    }
    if (res.itemRevision !== item.revision) {
      return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Reservation "${res.token}" itemRevision mismatch`);
    }
  }

  return { ok: true };
}

function parseSnapshotToState(raw) {
  if (!isPlainObject(raw)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Snapshot must be a plain object");
  }
  if (raw.version !== SNAPSHOT_VERSION) {
    return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Unsupported snapshot version: ${String(raw.version)}`);
  }
  if (!isNonNegInt(raw.revision)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Snapshot revision must be a non-negative integer");
  }
  if (!isPosInt(raw.nextItemSeq)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Snapshot nextItemSeq must be a positive integer");
  }
  if (!isPosInt(raw.nextReservationSeq)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Snapshot nextReservationSeq must be a positive integer");
  }
  if (!Array.isArray(raw.locations) || !Array.isArray(raw.actors) || !Array.isArray(raw.items) || !Array.isArray(raw.reservations) || !Array.isArray(raw.processedRequests)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Snapshot collections must be arrays");
  }

  const next = createEmptyState();
  next.revision = raw.revision;
  next.nextItemSeq = raw.nextItemSeq;
  next.nextReservationSeq = raw.nextReservationSeq;

  try {
    for (const entry of raw.locations) {
      if (!isPlainObject(entry) || !isNonEmptyString(entry.id)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Invalid location entry");
      }
      if (next.locations.has(entry.id)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Duplicate location "${entry.id}"`);
      }
      const cap = normalizeCapacity(entry, `location.${entry.id}`, null);
      next.locations.set(entry.id, { id: entry.id, maxWeight: cap.maxWeight, maxSlots: cap.maxSlots });
    }

    for (const entry of raw.actors) {
      if (!isPlainObject(entry) || !isNonEmptyString(entry.id)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Invalid actor entry");
      }
      if (next.actors.has(entry.id)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Duplicate actor "${entry.id}"`);
      }
      let locationId = null;
      if (entry.locationId !== undefined && entry.locationId !== null) {
        if (!isNonEmptyString(entry.locationId)) {
          return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid locationId on actor "${entry.id}"`);
        }
        locationId = entry.locationId;
      }
      if (!isPlainObject(entry.hands)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Actor "${entry.id}" hands must be an object`);
      }
      const handKeys = Object.keys(entry.hands).sort(cmpStr);
      if (handKeys.length === 0) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Actor "${entry.id}" must have at least one hand`);
      }
      const hands = Object.create(null);
      for (const h of handKeys) {
        if (!isNonEmptyString(h)) {
          return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid hand name on actor "${entry.id}"`);
        }
        hands[h] = normalizeCapacity(entry.hands[h], `actor.${entry.id}.hands.${h}`, 1);
      }
      next.actors.set(entry.id, { id: entry.id, locationId, hands });
    }

    for (const entry of raw.items) {
      if (!isPlainObject(entry) || !isNonEmptyString(entry.instanceId) || !isNonEmptyString(entry.defId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Invalid item entry");
      }
      if (next.items.has(entry.instanceId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Duplicate item "${entry.instanceId}"`);
      }
      if (!isPosInt(entry.quantity) || !isPosInt(entry.maxStack) || entry.quantity > entry.maxStack) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid stack bounds on item "${entry.instanceId}"`);
      }
      if (!isNonNegFinite(entry.unitWeight)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid unitWeight on item "${entry.instanceId}"`);
      }
      if (!isNonNegInt(entry.revision)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid revision on item "${entry.instanceId}"`);
      }
      const holder = normalizeHolder(entry.holder);
      if (!holder) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid holder on item "${entry.instanceId}"`);
      }
      let ownerId = null;
      if (entry.ownerId !== undefined && entry.ownerId !== null) {
        if (!isNonEmptyString(entry.ownerId)) {
          return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Invalid ownerId on item "${entry.instanceId}"`);
        }
        ownerId = entry.ownerId;
      }
      let bag = null;
      if (entry.bag !== undefined && entry.bag !== null) {
        bag = normalizeCapacity(entry.bag, `item.${entry.instanceId}.bag`, null);
        if (entry.maxStack !== 1 || entry.quantity !== 1) {
          return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Bag item "${entry.instanceId}" must have maxStack=1 and quantity=1`);
        }
      }
      const meta = normalizeMeta(entry.meta);
      next.items.set(entry.instanceId, {
        instanceId: entry.instanceId,
        defId: entry.defId,
        quantity: entry.quantity,
        maxStack: entry.maxStack,
        unitWeight: entry.unitWeight === 0 ? 0 : entry.unitWeight,
        bag,
        holder,
        ownerId,
        revision: entry.revision,
        meta,
      });
    }

    for (const entry of raw.reservations) {
      if (
        !isPlainObject(entry) ||
        !isNonEmptyString(entry.token) ||
        !isNonEmptyString(entry.itemId) ||
        !isNonEmptyString(entry.actorId) ||
        !isNonNegInt(entry.itemRevision) ||
        !isNonNegInt(entry.createdAtRevision)
      ) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "Invalid reservation entry");
      }
      if (next.reservations.has(entry.token)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Duplicate reservation token "${entry.token}"`);
      }
      if (next.itemReservations.has(entry.itemId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Multiple reservations for item "${entry.itemId}"`);
      }
      const rec = {
        token: entry.token,
        itemId: entry.itemId,
        actorId: entry.actorId,
        itemRevision: entry.itemRevision,
        createdAtRevision: entry.createdAtRevision,
      };
      next.reservations.set(rec.token, rec);
      next.itemReservations.set(rec.itemId, rec.token);
    }

    for (const reqId of raw.processedRequests) {
      if (!isNonEmptyString(reqId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, "processedRequests entries must be non-empty strings");
      }
      if (next.processedRequests.has(reqId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, `Duplicate processedRequest "${reqId}"`);
      }
      next.processedRequests.add(reqId);
    }
  } catch (err) {
    if (err instanceof CustodyError) {
      return fail(CUSTODY_ERROR_CODES.INVALID_SNAPSHOT, err.message);
    }
    throw err;
  }

  const valid = validateEntireState(next);
  if (!valid.ok) {
    return valid;
  }

  return { ok: true, state: next };
}

function checkRequestId(state, requestId) {
  if (requestId === undefined) {
    return { ok: true, requestId: null };
  }
  if (!isNonEmptyString(requestId)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "requestId must be a non-empty string");
  }
  if (state.processedRequests.has(requestId)) {
    return fail(CUSTODY_ERROR_CODES.DUPLICATE_REQUEST, `Duplicate request "${requestId}"`);
  }
  return { ok: true, requestId };
}

function checkWorldRevision(state, expectedWorldRevision) {
  if (expectedWorldRevision === undefined) {
    return { ok: true };
  }
  if (!isNonNegInt(expectedWorldRevision)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "expectedWorldRevision must be a non-negative integer");
  }
  if (state.revision !== expectedWorldRevision) {
    return fail(
      CUSTODY_ERROR_CODES.STALE_REVISION,
      `Stale world revision: expected ${expectedWorldRevision}, actual ${state.revision}`
    );
  }
  return { ok: true };
}

function checkItemRevision(item, expectedRevision, label = "expectedRevision") {
  if (expectedRevision === undefined) {
    return { ok: true };
  }
  if (!isNonNegInt(expectedRevision)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, `${label} must be a non-negative integer`);
  }
  if (item.revision !== expectedRevision) {
    return fail(
      CUSTODY_ERROR_CODES.STALE_REVISION,
      `Stale item revision for "${item.instanceId}": expected ${expectedRevision}, actual ${item.revision}`
    );
  }
  return { ok: true };
}

function checkActorAuthForItem(state, item, actorId, expectedOwnerId) {
  if (!isNonEmptyString(actorId) || !state.actors.has(actorId)) {
    return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Actor "${String(actorId)}" not found`);
  }
  if (expectedOwnerId !== undefined) {
    if (expectedOwnerId !== null && !isNonEmptyString(expectedOwnerId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "expectedOwnerId must be a non-empty string or null");
    }
    if (item.ownerId !== expectedOwnerId) {
      return fail(
        CUSTODY_ERROR_CODES.OWNERSHIP_MISMATCH,
        `Ownership mismatch on "${item.instanceId}": expected ${String(expectedOwnerId)}, actual ${String(item.ownerId)}`
      );
    }
  }
  if (item.ownerId !== null && item.ownerId !== actorId) {
    return fail(
      CUSTODY_ERROR_CODES.UNAUTHORIZED,
      `Actor "${actorId}" is not authorized to move item "${item.instanceId}" owned by "${item.ownerId}"`
    );
  }
  const root = getRootHolder(state, item.holder);
  if (!root.ok) return root;
  if (root.root.kind === "ground" && root.root.locationId !== state.actors.get(actorId).locationId) {
    return fail(CUSTODY_ERROR_CODES.UNAUTHORIZED, "Item is outside actor location");
  }
  const rootActor = getRootActorId(state, item.holder);
  if (rootActor !== null && rootActor !== actorId) {
    return fail(
      CUSTODY_ERROR_CODES.UNAUTHORIZED,
      `Actor "${actorId}" cannot access item "${item.instanceId}" held by "${rootActor}"`
    );
  }
  return { ok: true };
}

function checkReservationAccess(state, itemId, actorId, reservationToken, childrenMap) {
  const activeToken = state.itemReservations.get(itemId);
  if (reservationToken !== undefined && !isNonEmptyString(reservationToken)) {
    return fail(CUSTODY_ERROR_CODES.INVALID_RESERVATION, "reservationToken must be a non-empty string");
  }
  if (activeToken !== undefined) {
    const res = state.reservations.get(activeToken);
    if (reservationToken === undefined) {
      return fail(CUSTODY_ERROR_CODES.RESERVED, `Item "${itemId}" is reserved`);
    }
    if (reservationToken !== activeToken || !res || res.actorId !== actorId) {
      return fail(CUSTODY_ERROR_CODES.INVALID_RESERVATION, `Invalid reservation token for item "${itemId}"`);
    }
  } else if (reservationToken !== undefined) {
    return fail(CUSTODY_ERROR_CODES.INVALID_RESERVATION, `Reservation token "${reservationToken}" is not active for item "${itemId}"`);
  }

  // Prevent moving a bag if any nested item inside it has an active reservation.
  const subtreeIds = collectSubtreeItemIds(state, itemId, childrenMap);
  for (const subId of subtreeIds) {
    if (subId === itemId) {
      continue;
    }
    if (state.itemReservations.has(subId)) {
      return fail(CUSTODY_ERROR_CODES.RESERVED, `Nested item "${subId}" inside "${itemId}" is reserved`);
    }
  }

  return { ok: true, consumedToken: activeToken || null };
}

function checkMoveCapacities(state, sourceHolder, destHolder, movedWeight, destSlotDelta, childrenMap) {
  const destCap = getHolderCapacity(state, destHolder);
  if (!destCap) {
    return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, "Destination holder does not exist");
  }
  if (destSlotDelta > 0 && destCap.maxSlots !== null) {
    const curSlots = computeHolderSlotCount(state, destHolder, childrenMap);
    if (curSlots + destSlotDelta > destCap.maxSlots) {
      return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Destination exceeds maxSlots (${curSlots + destSlotDelta} > ${destCap.maxSlots})`);
    }
  }

  if (movedWeight === 0) {
    return { ok: true };
  }

  const destAncestors = getAncestorHolders(state, destHolder);
  if (!destAncestors) {
    return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, "Destination ancestor chain is invalid");
  }
  const sourceAncestors = sourceHolder ? getAncestorHolders(state, sourceHolder) : [];
  const sourceAncestorKeys = new Set((sourceAncestors || []).map(holderKey));
  const memo = new Map();

  for (const anc of destAncestors) {
    if (sourceAncestorKeys.has(holderKey(anc))) {
      // Moving within the same ancestor does not increase that ancestor's total weight.
      continue;
    }
    const cap = getHolderCapacity(state, anc);
    if (cap && cap.maxWeight !== null) {
      const curWeight = computeHolderContentsWeight(state, anc, childrenMap, memo);
      if (curWeight + movedWeight > cap.maxWeight + WEIGHT_EPSILON) {
        return fail(CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED, `Container "${holderKey(anc)}" exceeds maxWeight`);
      }
    }
  }

  return { ok: true };
}

function canMergeStacks(source, target, moveQty) {
  if (source.instanceId === target.instanceId) {
    return fail(CUSTODY_ERROR_CODES.STACK_INCOMPATIBLE, "Cannot merge an item into itself");
  }
  if (source.bag !== null || target.bag !== null) {
    return fail(CUSTODY_ERROR_CODES.STACK_INCOMPATIBLE, "Bag items cannot be merged");
  }
  if (source.defId !== target.defId) {
    return fail(CUSTODY_ERROR_CODES.STACK_INCOMPATIBLE, `Incompatible defId: "${source.defId}" vs "${target.defId}"`);
  }
  if (source.maxStack !== target.maxStack || source.unitWeight !== target.unitWeight) {
    return fail(CUSTODY_ERROR_CODES.STACK_INCOMPATIBLE, "Stack maxStack and unitWeight must match");
  }
  if (target.quantity + moveQty > target.maxStack) {
    return fail(
      CUSTODY_ERROR_CODES.CAPACITY_EXCEEDED,
      `Merged quantity ${target.quantity + moveQty} exceeds maxStack ${target.maxStack}`
    );
  }
  return { ok: true };
}

function allocateItemId(state, requestedId) {
  if (requestedId !== undefined) {
    if (!isNonEmptyString(requestedId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "instanceId must be a non-empty string");
    }
    if (state.items.has(requestedId)) {
      return fail(CUSTODY_ERROR_CODES.ALREADY_EXISTS, `Item "${requestedId}" already exists`);
    }
    return { ok: true, id: requestedId, bumpSeq: false };
  }
  let seq = state.nextItemSeq;
  while (state.items.has(`item_${seq}`)) {
    seq += 1;
  }
  return { ok: true, id: `item_${seq}`, bumpSeq: true, nextSeq: seq + 1 };
}

function allocateReservationToken(state) {
  let seq = state.nextReservationSeq;
  while (state.reservations.has(`res_${seq}`)) {
    seq += 1;
  }
  return { token: `res_${seq}`, nextSeq: seq + 1 };
}

export function createCustody(initialSnapshot) {
  let state = createEmptyState();

  if (initialSnapshot !== undefined) {
    const parsed = parseSnapshotToState(initialSnapshot);
    if (!parsed.ok) {
      throw new CustodyError(parsed.code, parsed.message);
    }
    state = parsed.state;
  }

  function commitMutation(requestId) {
    state.revision += 1;
    if (requestId !== null) {
      state.processedRequests.add(requestId);
    }
  }

  function consumeReservation(token) {
    if (!token) {
      return;
    }
    const res = state.reservations.get(token);
    if (res) {
      state.reservations.delete(token);
      state.itemReservations.delete(res.itemId);
    }
  }

  function registerLocation(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.id)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "Location id must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    if (state.locations.has(input.id)) {
      return fail(CUSTODY_ERROR_CODES.ALREADY_EXISTS, `Location "${input.id}" already exists`);
    }
    let cap;
    try {
      cap = normalizeCapacity(input, `location.${input.id}`, null);
    } catch (err) {
      if (err instanceof CustodyError) {
        return fail(err.code, err.message);
      }
      throw err;
    }
    const rec = { id: input.id, maxWeight: cap.maxWeight, maxSlots: cap.maxSlots };
    state.locations.set(rec.id, rec);
    commitMutation(reqCheck.requestId);
    return { ok: true, revision: state.revision, location: cloneLocation(rec) };
  }

  function registerActor(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.id)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "Actor id must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    if (state.actors.has(input.id)) {
      return fail(CUSTODY_ERROR_CODES.ALREADY_EXISTS, `Actor "${input.id}" already exists`);
    }
    let locationId = null;
    if (input.locationId !== undefined && input.locationId !== null) {
      if (!isNonEmptyString(input.locationId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "locationId must be a non-empty string or null");
      }
      if (!state.locations.has(input.locationId)) {
        return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Location "${input.locationId}" not found`);
      }
      locationId = input.locationId;
    }

    const hands = Object.create(null);
    try {
      if (input.hands === undefined) {
        hands.main = { maxWeight: null, maxSlots: 1 };
        hands.off = { maxWeight: null, maxSlots: 1 };
      } else if (Array.isArray(input.hands)) {
        if (input.hands.length === 0) {
          return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "hands must contain at least one hand");
        }
        const sorted = [...input.hands].sort(cmpStr);
        for (const h of sorted) {
          if (!isNonEmptyString(h)) {
            return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "Hand names must be non-empty strings");
          }
          if (Object.prototype.hasOwnProperty.call(hands, h)) {
            return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, `Duplicate hand "${h}"`);
          }
          hands[h] = { maxWeight: null, maxSlots: 1 };
        }
      } else if (isPlainObject(input.hands)) {
        const keys = Object.keys(input.hands).sort(cmpStr);
        if (keys.length === 0) {
          return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "hands must contain at least one hand");
        }
        for (const h of keys) {
          if (!isNonEmptyString(h)) {
            return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "Hand names must be non-empty strings");
          }
          hands[h] = normalizeCapacity(input.hands[h], `hands.${h}`, 1);
        }
      } else {
        return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "hands must be an array of names or an object");
      }
    } catch (err) {
      if (err instanceof CustodyError) {
        return fail(err.code, err.message);
      }
      throw err;
    }

    const rec = { id: input.id, locationId, hands };
    state.actors.set(rec.id, rec);
    commitMutation(reqCheck.requestId);
    return { ok: true, revision: state.revision, actor: cloneActor(rec) };
  }

  function setActorLocation(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.actorId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "actorId must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    const worldCheck = checkWorldRevision(state, input.expectedWorldRevision);
    if (!worldCheck.ok) {
      return worldCheck;
    }
    const actor = state.actors.get(input.actorId);
    if (!actor) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Actor "${input.actorId}" not found`);
    }
    let locationId = null;
    if (input.locationId !== null && input.locationId !== undefined) {
      if (!isNonEmptyString(input.locationId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "locationId must be a non-empty string or null");
      }
      if (!state.locations.has(input.locationId)) {
        return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Location "${input.locationId}" not found`);
      }
      locationId = input.locationId;
    }
    actor.locationId = locationId;
    commitMutation(reqCheck.requestId);
    return { ok: true, revision: state.revision, actor: cloneActor(actor) };
  }

  function spawnItem(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.defId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "defId must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    const worldCheck = checkWorldRevision(state, input.expectedWorldRevision);
    if (!worldCheck.ok) {
      return worldCheck;
    }

    const holder = normalizeHolder(input.holder);
    if (!holder || !holderExists(state, holder)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, "Invalid or missing holder");
    }

    const quantity = input.quantity === undefined ? 1 : input.quantity;
    if (!isPosInt(quantity)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_QUANTITY, "quantity must be a positive integer");
    }

    const maxStack = input.maxStack === undefined ? Math.max(1, quantity) : input.maxStack;
    if (!isPosInt(maxStack) || quantity > maxStack) {
      return fail(CUSTODY_ERROR_CODES.INVALID_QUANTITY, "maxStack must be a positive integer >= quantity");
    }

    const unitWeight = input.unitWeight === undefined ? 0 : input.unitWeight;
    if (!isNonNegFinite(unitWeight)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "unitWeight must be a non-negative finite number");
    }

    let bag = null;
    let meta = null;
    try {
      if (input.bag !== undefined && input.bag !== null) {
        bag = normalizeCapacity(input.bag, "bag", null);
        if (maxStack !== 1 || quantity !== 1) {
          return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "Bag items must have maxStack=1 and quantity=1");
        }
      }
      meta = normalizeMeta(input.meta);
    } catch (err) {
      if (err instanceof CustodyError) {
        return fail(err.code, err.message);
      }
      throw err;
    }

    let ownerId = null;
    if (input.ownerId !== undefined) {
      if (input.ownerId !== null) {
        if (!isNonEmptyString(input.ownerId) || !state.actors.has(input.ownerId)) {
          return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Owner actor "${String(input.ownerId)}" not found`);
        }
        ownerId = input.ownerId;
      }
    } else {
      ownerId = getRootActorId(state, holder);
    }

    const idAlloc = allocateItemId(state, input.instanceId);
    if (!idAlloc.ok) {
      return idAlloc;
    }

    const childrenMap = computeChildrenMap(state);
    const capCheck = checkMoveCapacities(state, null, holder, unitWeight * quantity, 1, childrenMap);
    if (!capCheck.ok) {
      return capCheck;
    }

    const item = {
      instanceId: idAlloc.id,
      defId: input.defId,
      quantity,
      maxStack,
      unitWeight: unitWeight === 0 ? 0 : unitWeight,
      bag,
      holder,
      ownerId,
      revision: 0,
      meta,
    };

    state.items.set(item.instanceId, item);
    if (idAlloc.bumpSeq) {
      state.nextItemSeq = idAlloc.nextSeq;
    }
    commitMutation(reqCheck.requestId);
    return { ok: true, revision: state.revision, item: cloneItem(item) };
  }

  function reserve(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.itemId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "itemId must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    const worldCheck = checkWorldRevision(state, input.expectedWorldRevision);
    if (!worldCheck.ok) {
      return worldCheck;
    }
    const item = state.items.get(input.itemId);
    if (!item) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Item "${input.itemId}" not found`);
    }
    const auth = checkActorAuthForItem(state, item, input.actorId, input.expectedOwnerId);
    if (!auth.ok) {
      return auth;
    }
    const revCheck = checkItemRevision(item, input.expectedRevision);
    if (!revCheck.ok) {
      return revCheck;
    }
    if (state.itemReservations.has(item.instanceId)) {
      return fail(CUSTODY_ERROR_CODES.ALREADY_RESERVED, `Item "${item.instanceId}" is already reserved`);
    }

    const alloc = allocateReservationToken(state);
    state.nextReservationSeq = alloc.nextSeq;
    commitMutation(reqCheck.requestId);

    const rec = {
      token: alloc.token,
      itemId: item.instanceId,
      actorId: input.actorId,
      itemRevision: item.revision,
      createdAtRevision: state.revision,
    };
    state.reservations.set(rec.token, rec);
    state.itemReservations.set(rec.itemId, rec.token);

    return { ok: true, revision: state.revision, reservation: cloneReservation(rec) };
  }

  function releaseReservation(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.token)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "token must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    const worldCheck = checkWorldRevision(state, input.expectedWorldRevision);
    if (!worldCheck.ok) {
      return worldCheck;
    }
    const res = state.reservations.get(input.token);
    if (!res) {
      return fail(CUSTODY_ERROR_CODES.INVALID_RESERVATION, `Reservation "${input.token}" not found`);
    }
    if (input.actorId !== undefined) {
      if (!isNonEmptyString(input.actorId) || res.actorId !== input.actorId) {
        return fail(CUSTODY_ERROR_CODES.UNAUTHORIZED, `Actor "${String(input.actorId)}" cannot release reservation "${input.token}"`);
      }
    }

    consumeReservation(res.token);
    commitMutation(reqCheck.requestId);
    return { ok: true, revision: state.revision, releasedToken: res.token, itemId: res.itemId };
  }

  function executeTransfer(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.itemId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "itemId must be a non-empty string");
    }
    const reqCheck = checkRequestId(state, input.requestId);
    if (!reqCheck.ok) {
      return reqCheck;
    }
    const worldCheck = checkWorldRevision(state, input.expectedWorldRevision);
    if (!worldCheck.ok) {
      return worldCheck;
    }
    const item = state.items.get(input.itemId);
    if (!item) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Item "${input.itemId}" not found`);
    }
    const auth = checkActorAuthForItem(state, item, input.actorId, input.expectedOwnerId);
    if (!auth.ok) {
      return auth;
    }
    const revCheck = checkItemRevision(item, input.expectedRevision);
    if (!revCheck.ok) {
      return revCheck;
    }

    const to = normalizeHolder(input.to);
    if (!to || !holderExists(state, to)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, "Invalid or missing destination holder");
    }

    const destination = getRootHolder(state, to);
    if (!destination.ok) return destination;
    const root = destination.root;
    const location = root.kind === "ground" ? root.locationId : state.actors.get(root.actorId).locationId;
    const actorLocation = state.actors.get(input.actorId).locationId;
    if (location !== actorLocation || (!location && root.actorId !== input.actorId)) {
      return fail(CUSTODY_ERROR_CODES.UNAUTHORIZED, "Destination is out of reach");
    }
    const moveQty = input.quantity === undefined ? item.quantity : input.quantity;
    if (!isPosInt(moveQty) || moveQty > item.quantity) {
      return fail(CUSTODY_ERROR_CODES.INVALID_QUANTITY, `Invalid transfer quantity ${String(moveQty)} for stack of ${item.quantity}`);
    }
    const isSplit = moveQty < item.quantity;
    if (isSplit && (item.bag !== null || item.maxStack <= 1)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_QUANTITY, `Item "${item.instanceId}" cannot be split`);
    }

    // Cycle check: cannot place a bag into itself or any of its descendants.
    if (to.kind === "bag") {
      if (to.bagId === item.instanceId) {
        return fail(CUSTODY_ERROR_CODES.CYCLE_DETECTED, `Cannot place bag "${item.instanceId}" inside itself`);
      }
      const destRoot = getRootHolder(state, to);
      if (!destRoot.ok) {
        return destRoot;
      }
      if (destRoot.visited.has(item.instanceId)) {
        return fail(CUSTODY_ERROR_CODES.CYCLE_DETECTED, `Cycle detected: "${to.bagId}" is inside "${item.instanceId}"`);
      }
    }

    const childrenMap = computeChildrenMap(state);
    const resCheck = checkReservationAccess(state, item.instanceId, input.actorId, input.reservationToken, childrenMap);
    if (!resCheck.ok) {
      return resCheck;
    }

    // Resolve target merge item if requested.
    let mergeTarget = null;
    if (input.mergeIntoId !== undefined) {
      if (!isNonEmptyString(input.mergeIntoId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "mergeIntoId must be a non-empty string");
      }
      mergeTarget = state.items.get(input.mergeIntoId);
      if (!mergeTarget) {
        return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Merge target "${input.mergeIntoId}" not found`);
      }
      if (!sameHolder(mergeTarget.holder, to)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, `Merge target "${input.mergeIntoId}" is not in destination holder`);
      }
      const targetRevCheck = checkItemRevision(mergeTarget, input.expectedTargetRevision, "expectedTargetRevision");
      if (!targetRevCheck.ok) {
        return targetRevCheck;
      }
      if (state.itemReservations.has(mergeTarget.instanceId)) {
        return fail(CUSTODY_ERROR_CODES.RESERVED, `Merge target "${mergeTarget.instanceId}" is reserved`);
      }
      const mergeCompat = canMergeStacks(item, mergeTarget, moveQty);
      if (!mergeCompat.ok) {
        return mergeCompat;
      }
    }

    // Resolve newOwnerId.
    let nextOwnerId;
    if (input.newOwnerId !== undefined) {
      if (input.newOwnerId !== null) {
        if (!isNonEmptyString(input.newOwnerId) || !state.actors.has(input.newOwnerId)) {
          return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `newOwnerId actor "${String(input.newOwnerId)}" not found`);
        }
        nextOwnerId = input.newOwnerId;
      } else {
        nextOwnerId = null;
      }
    } else if (to.kind === "hand") {
      nextOwnerId = to.actorId;
    } else if (to.kind === "ground") {
      nextOwnerId = null;
    } else {
      const bagRootActor = getRootActorId(state, to);
      nextOwnerId = bagRootActor !== null ? bagRootActor : item.ownerId;
    }

    if (mergeTarget && mergeTarget.ownerId !== nextOwnerId) {
      return fail(CUSTODY_ERROR_CODES.OWNERSHIP_MISMATCH, "Cannot merge across owners");
    }
    // Compute moved weight & slot delta.
    const movedWeight = isSplit
      ? item.unitWeight * moveQty
      : computeItemWeightMemo(item, childrenMap, new Map(), new Set());

    const sameDest = sameHolder(item.holder, to);
    let destSlotDelta = 0;
    if (mergeTarget !== null) {
      destSlotDelta = 0;
    } else if (isSplit) {
      destSlotDelta = 1;
    } else if (!sameDest) {
      destSlotDelta = 1;
    }

    const capCheck = checkMoveCapacities(state, item.holder, to, movedWeight, destSlotDelta, childrenMap);
    if (!capCheck.ok) {
      return capCheck;
    }

    // Pre-validate splitInstanceId before mutating anything.
    let splitAlloc = null;
    if (isSplit && mergeTarget === null) {
      splitAlloc = allocateItemId(state, input.splitInstanceId);
      if (!splitAlloc.ok) {
        return splitAlloc;
      }
    }

    // All checks passed — commit atomically.
    consumeReservation(resCheck.consumedToken);

    let resultItem;
    let sourceItemView = null;

    if (mergeTarget !== null) {
      mergeTarget.quantity += moveQty;
      mergeTarget.revision += 1;
      if (input.newOwnerId !== undefined) {
        mergeTarget.ownerId = nextOwnerId;
      }
      if (isSplit) {
        item.quantity -= moveQty;
        item.revision += 1;
        sourceItemView = cloneItem(item);
      } else {
        state.items.delete(item.instanceId);
      }
      resultItem = cloneItem(mergeTarget);
    } else if (isSplit) {
      item.quantity -= moveQty;
      item.revision += 1;
      const splitItem = {
        instanceId: splitAlloc.id,
        defId: item.defId,
        quantity: moveQty,
        maxStack: item.maxStack,
        unitWeight: item.unitWeight,
        bag: null,
        holder: cloneHolder(to),
        ownerId: nextOwnerId,
        revision: 0,
        meta: item.meta === null ? null : normalizeJsonValue(item.meta, "meta"),
      };
      state.items.set(splitItem.instanceId, splitItem);
      if (splitAlloc.bumpSeq) {
        state.nextItemSeq = splitAlloc.nextSeq;
      }
      resultItem = cloneItem(splitItem);
      sourceItemView = cloneItem(item);
    } else {
      item.holder = cloneHolder(to);
      item.ownerId = nextOwnerId;
      item.revision += 1;
      resultItem = cloneItem(item);
      sourceItemView = cloneItem(item);
    }

    commitMutation(reqCheck.requestId);

    return {
      ok: true,
      revision: state.revision,
      item: resultItem,
      sourceItem: sourceItemView,
      split: isSplit,
      merged: mergeTarget !== null,
    };
  }

  function transfer(input) {
    return executeTransfer(input);
  }

  function pickup(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.actorId) || !isNonEmptyString(input.itemId) || !isNonEmptyString(input.hand)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "pickup requires actorId, itemId, and hand");
    }
    const actor = state.actors.get(input.actorId);
    if (!actor) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Actor "${input.actorId}" not found`);
    }
    const item = state.items.get(input.itemId);
    if (!item) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Item "${input.itemId}" not found`);
    }
    if (item.holder.kind !== "ground") {
      return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, `Item "${input.itemId}" is not on the ground`);
    }
    if (input.locationId !== undefined) {
      if (!isNonEmptyString(input.locationId)) {
        return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "locationId must be a non-empty string");
      }
      if (item.holder.locationId !== input.locationId) {
        return fail(CUSTODY_ERROR_CODES.INVALID_HOLDER, `Item "${input.itemId}" is not at location "${input.locationId}"`);
      }
    } else if (actor.locationId !== null && item.holder.locationId !== actor.locationId) {
      return fail(
        CUSTODY_ERROR_CODES.INVALID_HOLDER,
        `Actor "${actor.id}" at "${actor.locationId}" cannot pick up item at "${item.holder.locationId}"`
      );
    }

    return executeTransfer({
      actorId: input.actorId,
      itemId: input.itemId,
      to: { kind: "hand", actorId: input.actorId, hand: input.hand },
      quantity: input.quantity,
      newOwnerId: input.actorId,
      expectedOwnerId: input.expectedOwnerId,
      expectedRevision: input.expectedRevision,
      expectedTargetRevision: input.expectedTargetRevision,
      expectedWorldRevision: input.expectedWorldRevision,
      reservationToken: input.reservationToken,
      requestId: input.requestId,
      mergeIntoId: input.mergeIntoId,
      splitInstanceId: input.splitInstanceId,
    });
  }

  function drop(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.actorId) || !isNonEmptyString(input.itemId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "drop requires actorId and itemId");
    }
    const actor = state.actors.get(input.actorId);
    if (!actor) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Actor "${input.actorId}" not found`);
    }
    const item = state.items.get(input.itemId);
    if (!item) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Item "${input.itemId}" not found`);
    }
    const rootActor = getRootActorId(state, item.holder);
    if (rootActor !== input.actorId) {
      return fail(CUSTODY_ERROR_CODES.UNAUTHORIZED, `Item "${input.itemId}" is not held by actor "${input.actorId}"`);
    }

    const locationId = input.locationId !== undefined ? input.locationId : actor.locationId;
    if (!isNonEmptyString(locationId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "drop requires a valid locationId or actor.locationId");
    }
    const releaseOwnership = input.releaseOwnership === undefined ? true : Boolean(input.releaseOwnership);

    return executeTransfer({
      actorId: input.actorId,
      itemId: input.itemId,
      to: { kind: "ground", locationId },
      quantity: input.quantity,
      newOwnerId: releaseOwnership ? null : item.ownerId,
      expectedOwnerId: input.expectedOwnerId,
      expectedRevision: input.expectedRevision,
      expectedTargetRevision: input.expectedTargetRevision,
      expectedWorldRevision: input.expectedWorldRevision,
      reservationToken: input.reservationToken,
      requestId: input.requestId,
      mergeIntoId: input.mergeIntoId,
      splitInstanceId: input.splitInstanceId,
    });
  }

  function splitStack(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.itemId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "splitStack requires itemId");
    }
    const item = state.items.get(input.itemId);
    if (!item) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Item "${input.itemId}" not found`);
    }
    if (!isPosInt(input.quantity) || input.quantity >= item.quantity) {
      return fail(CUSTODY_ERROR_CODES.INVALID_QUANTITY, "splitStack quantity must be an integer between 1 and item.quantity - 1");
    }
    return executeTransfer({
      actorId: input.actorId,
      itemId: input.itemId,
      to: cloneHolder(item.holder),
      quantity: input.quantity,
      newOwnerId: item.ownerId,
      expectedOwnerId: input.expectedOwnerId,
      expectedRevision: input.expectedRevision,
      expectedWorldRevision: input.expectedWorldRevision,
      reservationToken: input.reservationToken,
      requestId: input.requestId,
      splitInstanceId: input.splitInstanceId,
    });
  }

  function mergeStacks(input) {
    if (!isPlainObject(input) || !isNonEmptyString(input.sourceId) || !isNonEmptyString(input.targetId)) {
      return fail(CUSTODY_ERROR_CODES.INVALID_INPUT, "mergeStacks requires sourceId and targetId");
    }
    const target = state.items.get(input.targetId);
    if (!target) {
      return fail(CUSTODY_ERROR_CODES.NOT_FOUND, `Merge target "${input.targetId}" not found`);
    }
    return executeTransfer({
      actorId: input.actorId,
      itemId: input.sourceId,
      to: cloneHolder(target.holder),
      quantity: input.quantity,
      newOwnerId: target.ownerId,
      expectedOwnerId: input.expectedOwnerId,
      expectedRevision: input.expectedSourceRevision,
      expectedTargetRevision: input.expectedTargetRevision,
      expectedWorldRevision: input.expectedWorldRevision,
      reservationToken: input.reservationToken,
      requestId: input.requestId,
      mergeIntoId: input.targetId,
    });
  }

  function snapshot() {
    const locations = [...state.locations.values()]
      .sort((a, b) => cmpStr(a.id, b.id))
      .map(cloneLocation);
    const actors = [...state.actors.values()]
      .sort((a, b) => cmpStr(a.id, b.id))
      .map(cloneActor);
    const items = [...state.items.values()]
      .sort((a, b) => cmpStr(a.instanceId, b.instanceId))
      .map(cloneItem);
    const reservations = [...state.reservations.values()]
      .sort((a, b) => cmpStr(a.token, b.token))
      .map(cloneReservation);
    const processedRequests = [...state.processedRequests].sort(cmpStr);

    return {
      version: SNAPSHOT_VERSION,
      revision: state.revision,
      nextItemSeq: state.nextItemSeq,
      nextReservationSeq: state.nextReservationSeq,
      locations,
      actors,
      items,
      reservations,
      processedRequests,
    };
  }

  function restore(rawSnapshot) {
    const parsed = parseSnapshotToState(rawSnapshot);
    if (!parsed.ok) {
      return parsed;
    }
    state = parsed.state;
    return { ok: true, revision: state.revision };
  }

  function getRevision() {
    return state.revision;
  }

  function getLocation(locationId) {
    if (!isNonEmptyString(locationId)) {
      return null;
    }
    const loc = state.locations.get(locationId);
    return loc ? cloneLocation(loc) : null;
  }

  function getActor(actorId) {
    if (!isNonEmptyString(actorId)) {
      return null;
    }
    const actor = state.actors.get(actorId);
    return actor ? cloneActor(actor) : null;
  }

  function getItem(instanceId) {
    if (!isNonEmptyString(instanceId)) {
      return null;
    }
    const item = state.items.get(instanceId);
    return item ? cloneItem(item) : null;
  }

  function getReservation(token) {
    if (!isNonEmptyString(token)) {
      return null;
    }
    const res = state.reservations.get(token);
    return res ? cloneReservation(res) : null;
  }

  function listItems(holderFilter) {
    let normalized = null;
    if (holderFilter !== undefined) {
      normalized = normalizeHolder(holderFilter);
      if (!normalized) {
        return [];
      }
    }
    const out = [];
    for (const item of state.items.values()) {
      if (normalized === null || sameHolder(item.holder, normalized)) {
        out.push(item);
      }
    }
    out.sort((a, b) => cmpStr(a.instanceId, b.instanceId));
    return out.map(cloneItem);
  }

  function getContentsWeight(holderInput) {
    const holder = normalizeHolder(holderInput);
    if (!holder || !holderExists(state, holder)) {
      return null;
    }
    return computeHolderContentsWeight(state, holder);
  }

  function getItemTotalWeight(instanceId) {
    if (!isNonEmptyString(instanceId)) {
      return null;
    }
    const item = state.items.get(instanceId);
    if (!item) {
      return null;
    }
    return computeItemWeightMemo(item, computeChildrenMap(state), new Map(), new Set());
  }

  return Object.freeze({
    registerLocation,
    registerActor,
    setActorLocation,
    spawnItem,
    reserve,
    releaseReservation,
    transfer,
    pickup,
    drop,
    splitStack,
    mergeStacks,
    snapshot,
    restore,
    getRevision,
    getLocation,
    getActor,
    getItem,
    getReservation,
    listItems,
    getContentsWeight,
    getItemTotalWeight,
  });
}
