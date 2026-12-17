// Shared zone replication wire + replica helpers (Node and Bun).
import assert from "node:assert/strict";
import { WireCodec, PROTOBUF } from "../../multiplayer-sdk/sdk/browser/match-v1.js";
import { createSceneReplica } from "../../multiplayer-sdk/sdk/browser/scene.js";

export { WireCodec, PROTOBUF };

export const MATCH = "zone-rep";
export const RELEASE = "r1";
export const STABLE = ["dock/cup", "dock/guard"];
export const OWNER_DOCK = 1;
export const OWNER_CAFE = 2;
export const PUBLIC_FIELDS = ["id", "position", "parent", "visible"];
export const SCHEMA = {
  Input: { ping: [1, "sint32"] },
  View: {
    rev: [1, "uint32"],
    epoch: [2, "uint32"],
    full: [3, "bool"],
    rows: [4, "Row[]"],
  },
  Row: {
    id: [1, "uint32"],
    owner: [2, "uint32"],
    entityId: [3, "string"],
    position: [4, "double[]"],
    visible: [5, "bool"],
    parent: [6, "string?"],
  },
  Result: { ok: [1, "bool"] },
};

export function codec() {
  const c = new WireCodec();
  c.decode(
    new WireCodec().encode({
      type: "schema",
      matchId: MATCH,
      release: RELEASE,
      wireSchema: SCHEMA,
    }),
  );
  return c;
}

export function schemaBytes() {
  return new WireCodec().encode({
    type: "schema",
    matchId: MATCH,
    release: RELEASE,
    wireSchema: SCHEMA,
  });
}

/** Allowlisted Row[] for Protobuf View — never private properties. */
export function toWireRows(rows) {
  return rows.map(([id, owner, props]) => {
    const wire = {
      id,
      owner,
      entityId: props.id,
      position: [...props.position],
      visible: props.visible === true,
    };
    if (typeof props.parent === "string" && props.parent) {
      wire.parent = props.parent;
    }
    return wire;
  });
}

/** Replica rows solely from a decoded View (order preserved). */
export function rowsFromDecodedView(view) {
  if (!view || !Array.isArray(view.rows)) {
    throw Error("Expected decoded view.rows");
  }
  return view.rows.map((row) => {
    if (!row || typeof row.id !== "number" || typeof row.owner !== "number") {
      throw Error("Expected decoded row id/owner");
    }
    if (typeof row.entityId !== "string" || !row.entityId) {
      throw Error("Expected decoded row entityId");
    }
    if (!Array.isArray(row.position) || row.position.length !== 3) {
      throw Error("Expected decoded row position");
    }
    const properties = {
      id: row.entityId,
      position: [...row.position],
      visible: row.visible === true,
    };
    if (typeof row.parent === "string" && row.parent) {
      properties.parent = row.parent;
    }
    if (Object.hasOwn(properties, "secret")) {
      throw Error("Decoded row must not carry secret");
    }
    return [row.id, row.owner, properties];
  });
}

export function assertSecretAbsent(bytes) {
  const text = new TextDecoder().decode(bytes);
  assert.equal(text.includes("secret"), false);
  assert.equal(text.includes("-intent"), false);
}

export function buildStateBytes(enc, packet, epoch, tick) {
  const full = Array.isArray(packet.rows);
  const bytes = enc.encode({
    type: "state",
    matchId: MATCH,
    tick,
    processedAck: tick,
    view: {
      rev: packet.rev,
      epoch,
      full,
      rows: toWireRows(packet.rows),
    },
  });
  assert.ok(bytes instanceof Uint8Array);
  assert.notEqual(bytes[0], 0x7b);
  assertSecretAbsent(bytes);
  return bytes;
}

/** Protobuf state View with complete Row[]; returns decoded view only. */
export function roundTripView(enc, dec, view, tick) {
  const bytes = enc.encode({
    type: "state",
    matchId: MATCH,
    tick,
    processedAck: tick,
    view,
  });
  assert.ok(bytes instanceof Uint8Array);
  assert.notEqual(bytes[0], 0x7b);
  assertSecretAbsent(bytes);
  const msg = dec.decode(bytes);
  assert.equal(msg.type, "state");
  assert.equal(typeof msg.view.rev, "number");
  assert.equal(typeof msg.view.epoch, "number");
  assert.ok(Array.isArray(msg.view.rows));
  return msg.view;
}

export function requireCapture(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw Error("Expected capture object");
  }
  if (!Array.isArray(doc.frames) || doc.frames.length < 2) {
    throw Error("Expected two frames");
  }
  for (let i = 0; i < 2; i++) {
    const frame = doc.frames[i];
    if (!frame || typeof frame !== "object" || !Array.isArray(frame.entities)) {
      throw Error("Expected frames[" + i + "].entities array");
    }
  }
  return doc;
}

export function assignIds(frames) {
  const ids = new Set();
  for (const frame of frames) {
    for (const entity of frame.entities) {
      if (typeof entity?.id === "string" && entity.id) ids.add(entity.id);
    }
  }
  const ordered = [...ids].sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  );
  const toNum = new Map();
  ordered.forEach((id, i) => {
    toNum.set(id, i + 1);
  });
  return { toNum };
}

function ownerFor(id, zone) {
  if (zone === "cafe") return OWNER_CAFE;
  if (id.startsWith("cafe/")) return OWNER_CAFE;
  return OWNER_DOCK;
}

/**
 * Authoritative protocol-1 rows from one Runtime capture frame.
 * row = [numericId, owner, properties]; id string kept in properties for checks.
 */
export function rowsFromFrame(frame, toNum, zone) {
  if (!frame || !Array.isArray(frame.entities)) {
    throw Error("Expected frame.entities array");
  }
  const rows = [];
  for (const entity of frame.entities) {
    if (!entity || typeof entity.id !== "string" || !entity.id) {
      throw Error("Expected entity.id string");
    }
    const id = toNum.get(entity.id);
    if (!id) throw Error("Unknown entity id " + entity.id);
    if (!Array.isArray(entity.position) || entity.position.length !== 3) {
      throw Error("Expected position for " + entity.id);
    }
    const properties = {
      id: entity.id,
      position: [...entity.position],
      visible: entity.visible !== false,
    };
    if (typeof entity.parent === "string" && entity.parent) {
      properties.parent = entity.parent;
    }
    if (entity.id === "dock/guard") properties.secret = zone + "-intent";
    rows.push([id, ownerFor(entity.id, zone), properties]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  return rows;
}

function project(row) {
  return {
    owner: row[1],
    properties: { ...(row[2] ?? {}) },
  };
}

export function peerReplica(label, extra = {}) {
  const created = [];
  const removed = [];
  const ownership = [];
  const handles = new Map();
  const r = createSceneReplica({
    project,
    create(id, owner, properties) {
      const handle = {
        peer: label,
        id,
        owner,
        properties: { ...properties },
      };
      created.push(id);
      handles.set(id, handle);
      return handle;
    },
    update(handle, owner, properties) {
      handle.owner = owner;
      handle.properties = { ...properties };
    },
    remove(handle) {
      removed.push(handle.id);
      handles.delete(handle.id);
    },
    ownership(handle, owner, previous) {
      ownership.push([handle.id, owner, previous]);
    },
    ...extra,
  });
  return { r, created, removed, ownership, handles };
}

export function publicPose(handle) {
  if (!handle) return null;
  const p = handle.properties;
  const out = {
    id: p.id,
    position: p.position ? [...p.position] : null,
    visible: p.visible === true,
  };
  if (typeof p.parent === "string") out.parent = p.parent;
  return out;
}

export function posesEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function applyWireView(replica, view) {
  const rows = rowsFromDecodedView(view);
  return replica.apply({ rev: view.rev, rows }, view.epoch);
}

export function applyWireState(replica, dec, bytes) {
  assert.ok(bytes instanceof Uint8Array);
  assertSecretAbsent(bytes);
  const msg = dec.decode(bytes);
  if (msg.type !== "state") throw Error("Expected state frame");
  return applyWireView(replica, msg.view);
}

/**
 * Encode allowlisted rows on the wire; apply only rows rebuilt from DECODED view.
 */
export function applyDecoded(replica, enc, dec, packet, epoch, tick) {
  const full = Array.isArray(packet.rows);
  const view = roundTripView(
    enc,
    dec,
    {
      rev: packet.rev,
      epoch,
      full,
      rows: toWireRows(packet.rows),
    },
    tick,
  );
  assert.equal(view.rev, packet.rev);
  assert.equal(view.epoch, epoch);
  assert.equal(view.full, full);
  assert.equal(view.rows.length, packet.rows.length);
  for (let i = 0; i < packet.rows.length; i++) {
    const src = packet.rows[i];
    const got = view.rows[i];
    assert.equal(got.id, src[0]);
    assert.equal(got.owner, src[1]);
    assert.equal(got.entityId, src[2].id);
    assert.deepEqual([...got.position], src[2].position);
    assert.equal(Object.hasOwn(got, "secret"), false);
  }
  return applyWireView(replica, view);
}

/**
 * WebSocket client: PROTOBUF subprotocol, schema first frame, auto-apply state to replica.
 */
export function connectZonePeer(wsBase, label, peer, waitMs = 5000) {
  const sep = wsBase.includes("?") ? "&" : "?";
  const url = wsBase + sep + "peer=" + encodeURIComponent(label);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, [PROTOBUF]);
    ws.binaryType = "arraybuffer";
    let dec = null;
    let live = false;
    const stateEvents = [];
    let closed = false;

    const timer = setTimeout(() => {
      if (!live) reject(Error("Zone peer open timeout: " + label));
    }, waitMs);

    ws.onerror = () => {
      if (!live) reject(Error("WebSocket error: " + label));
    };
    ws.onclose = () => {
      closed = true;
      clearTimeout(timer);
    };
    ws.onmessage = ({ data }) => {
      if (typeof data === "string") {
        ws.close(4400, "text");
        reject(Error("Text frame from server"));
        return;
      }
      const bytes = new Uint8Array(data);
      if (!dec) {
        dec = new WireCodec();
        const msg = dec.decode(bytes);
        if (msg.type !== "schema") {
          reject(Error("Expected schema frame"));
          return;
        }
        live = true;
        clearTimeout(timer);
        resolve({
          label,
          ws,
          dec,
          ...peer,
          async waitState(pred, ms = waitMs) {
            const until = Date.now() + ms;
            while (Date.now() < until) {
              const i = pred ? stateEvents.findIndex(pred) : stateEvents.length ? 0 : -1;
              if (i >= 0) return stateEvents.splice(i, 1)[0];
              await new Promise((r) => setTimeout(r, 15));
              if (closed) throw Error("closed");
            }
            throw Error("waitState timeout: " + label);
          },
          close() {
            ws.close();
          },
        });
        return;
      }
      const msg = dec.decode(bytes);
      if (msg.type === "state") {
        const applied = applyWireView(peer.r, msg.view);
        const evt = { view: msg.view, applied, tick: msg.tick };
        stateEvents.push(evt);
      }
    };
  });
}