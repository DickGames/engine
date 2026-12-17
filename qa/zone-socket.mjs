// Bun QA: loopback WebSocket zone replication (match-v1 binary, PROTOBUF subprotocol).
// Usage: bun qa/zone-socket.mjs CAPTURE_JSON
import { resolve as pathResolve } from "node:path";
import {
  MATCH,
  OWNER_CAFE,
  OWNER_DOCK,
  PROTOBUF,
  PUBLIC_FIELDS,
  STABLE,
  assignIds,
  assertSecretAbsent,
  buildStateBytes,
  codec,
  connectZonePeer,
  peerReplica,
  posesEqual,
  publicPose,
  requireCapture,
  rowsFromDecodedView,
  rowsFromFrame,
  schemaBytes,
} from "./zone-wire.mjs";

const DEADLINE_MS = 15_000;
const schemaFrame = schemaBytes();

import assert from "node:assert/strict";

export function createZoneReplicationServer() {
  const enc = codec();
  const sockets = new Map();
  let tick = 1;
  let server = null;

  function sendState(label, packet, epoch) {
    const ws = sockets.get(label);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw Error("Socket not open: " + label);
    }
    const bytes = buildStateBytes(enc, packet, epoch, tick++);
    ws.send(bytes);
    return bytes;
  }

  return {
    get port() {
      return server?.port;
    },
    start() {
      const sch = schemaFrame;
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req, srv) {
          const peer = new URL(req.url).searchParams.get("peer");
          if (!peer) return new Response("peer required", { status: 400 });
          const protocols = req.headers.get("sec-websocket-protocol");
          if (!protocols || !protocols.split(",").map((p) => p.trim()).includes(PROTOBUF)) {
            return new Response("PROTOBUF subprotocol required", { status: 426 });
          }
          if (srv.upgrade(req, {
            data: { peer },
            headers: { "Sec-WebSocket-Protocol": PROTOBUF },
          })) {
            return;
          }
          return new Response("upgrade failed", { status: 500 });
        },
        websocket: {
          open(ws) {
            const label = ws.data.peer;
            if (sockets.get(label) && sockets.get(label) !== ws) {
              sockets.get(label).close(4000, "replaced");
            }
            sockets.set(label, ws);
            ws.send(sch);
          },
          message(ws, raw) {
            if (typeof raw === "string") {
              ws.close(4400, "text");
            }
          },
          close(ws) {
            const label = ws.data.peer;
            if (sockets.get(label) === ws) sockets.delete(label);
          },
        },
      });
      return server.port;
    },
    stop(force = true) {
      for (const ws of sockets.values()) ws.close();
      sockets.clear();
      server?.stop(force);
      server = null;
    },
    sendState,
    wsUrl() {
      return "ws://127.0.0.1:" + server.port + "/";
    },
  };
}

/**
 * Same lifecycle as checkZoneReplication, but state rides real WebSocket binary frames.
 */
export async function checkZoneReplicationSocket(capture) {
  const doc = requireCapture(capture);
  const pier = doc.frames[0];
  const cafe = doc.frames[1];
  const { toNum } = assignIds(doc.frames);
  for (const id of STABLE) {
    if (!toNum.has(id)) throw Error("Expected stable id " + id);
  }
  if (!toNum.has("dock/post")) throw Error("Expected dock/post in capture");
  if (!toNum.has("cafe/post")) throw Error("Expected cafe/post in capture");

  const pierRows = rowsFromFrame(pier, toNum, "dock");
  const cafeRows = rowsFromFrame(cafe, toNum, "cafe");
  const guardId = toNum.get("dock/guard");
  const cupId = toNum.get("dock/cup");
  const postId = toNum.get("dock/post");
  const cafePostId = toNum.get("cafe/post");

  const host = createZoneReplicationServer();
  host.start();
  const base = host.wsUrl();

  try {
    const a = await connectZonePeer(base, "a", peerReplica("a", {
      localOwner: OWNER_DOCK,
      allowlist: PUBLIC_FIELDS,
    }));
    const returning = peerReplica("b", { allowlist: PUBLIC_FIELDS });
    const b = await connectZonePeer(base, "b", returning);
    assert.equal(a.ws.protocol, PROTOBUF);
    assert.equal(b.ws.protocol, PROTOBUF);

    const pierA = host.sendState("a", { rev: 1, rows: pierRows }, 0);
    const pierB = host.sendState("b", { rev: 1, rows: pierRows }, 0);
    assertSecretAbsent(pierA);
    assertSecretAbsent(pierB);

    await a.waitState((e) => e.view.rev === 1 && e.applied === true);
    await b.waitState((e) => e.view.rev === 1 && e.applied === true);
    assert.equal(a.r.baselineReady, true);
    assert.equal(b.r.baselineReady, true);

    const guardHandleA = a.r.get(guardId);
    const cupHandleA = a.r.get(cupId);
    assert.ok(guardHandleA);
    assert.ok(cupHandleA);
    assert.equal(guardHandleA.owner, OWNER_DOCK);
    assert.equal(Object.hasOwn(guardHandleA.properties, "secret"), false);
    assert.equal(guardHandleA.properties.id, "dock/guard");
    assert.deepEqual(
      guardHandleA.properties.position,
      pier.entities.find((e) => e.id === "dock/guard").position,
    );

    assert.equal(a.r.writeLocal(guardId, { position: [0, 0, 0] }), true);
    assert.deepEqual(a.r.get(guardId).properties.position, [0, 0, 0]);

    host.sendState("a", { rev: 2, rows: cafeRows }, 0);
    // Disconnect before the transfer. Reuse game handles on the next socket.
    const staleEpoch = b.r.epoch;
    const guardB = b.r.get(guardId);
    b.close();
    await a.waitState((e) => e.view.rev === 2 && e.applied === true);

    assert.equal(a.r.get(guardId), guardHandleA);
    assert.equal(a.r.get(cupId), cupHandleA);
    assert.equal(guardHandleA.owner, OWNER_CAFE);
    assert.equal(cupHandleA.owner, OWNER_CAFE);
    const ownershipById = new Map(a.ownership.map((row) => [row[0], row]));
    assert.deepEqual(ownershipById.get(guardId), [
      guardId,
      OWNER_CAFE,
      OWNER_DOCK,
    ]);
    assert.deepEqual(ownershipById.get(cupId), [cupId, OWNER_CAFE, OWNER_DOCK]);
    assert.equal(a.r.writeLocal(guardId, { position: [1, 1, 1] }), false);
    assert.equal(a.r.get(postId), undefined);
    assert.ok(a.removed.includes(postId));
    assert.ok(a.r.get(cafePostId));
    assert.notDeepEqual(guardHandleA.properties.position, [0, 0, 0]);
    assert.deepEqual(
      guardHandleA.properties.position,
      cafe.entities.find((e) => e.id === "dock/guard").position,
    );

    const late = await connectZonePeer(base, "late", peerReplica("late", {
      allowlist: PUBLIC_FIELDS,
    }));
    host.sendState("late", { rev: 2, rows: cafeRows }, 0);
    await late.waitState((e) => e.view.rev === 2 && e.applied === true);
    assert.equal(late.r.get(postId), undefined);
    assert.ok(late.r.get(guardId));
    assert.equal(late.r.get(guardId).owner, OWNER_CAFE);
    assert.equal(late.r.get(guardId).properties.id, "dock/guard");

    const b2 = await connectZonePeer(base, "b", returning);
    b2.r.reconnect(1);
    assert.equal(b2.r.baselineReady, false);
    host.sendState("b", { rev: 9, rows: cafeRows }, staleEpoch);
    const staleEvt = await b2.waitState((e) => e.view.rev === 9);
    assert.equal(staleEvt.applied, false);
    assert.equal(b2.r.get(guardId), guardB);
    assert.equal(guardB.owner, OWNER_DOCK);

    host.sendState("b", { rev: 1, rows: cafeRows }, 1);
    await b2.waitState((e) => e.view.rev === 1 && e.applied === true);
    assert.equal(b2.r.baselineReady, true);
    assert.equal(b2.r.get(guardId), guardB);
    assert.equal(guardB.owner, OWNER_CAFE);
    assert.equal(b2.r.get(postId), undefined);

    host.sendState("a", { rev: 1, rows: pierRows }, 0);
    const rollback = await a.waitState((e) => e.view.rev === 1);
    assert.equal(rollback.applied, false);

    const poseA = {
      guard: publicPose(a.r.get(guardId)),
      cup: publicPose(a.r.get(cupId)),
    };
    const poseB = {
      guard: publicPose(b2.r.get(guardId)),
      cup: publicPose(b2.r.get(cupId)),
    };
    const poseLate = {
      guard: publicPose(late.r.get(guardId)),
      cup: publicPose(late.r.get(cupId)),
    };
    assert.ok(posesEqual(poseA, poseB));
    assert.ok(posesEqual(poseA, poseLate));

    a.r.dispose();
    b2.r.dispose();
    late.r.dispose();
    a.close();
    b2.close();
    late.close();

    return {
      ok: true,
      transport: "websocket-loopback",
      subprotocol: PROTOBUF,
      stableHandles: true,
      removed: true,
      redacted: true,
      ownership: true,
      lateJoin: true,
      reconnect: true,
      staleEpoch: true,
      freshBaseline: true,
      equalPoses: true,
      wire: "match-v1-view",
      wireRows: true,
      entities: cafeRows.length,
      cycles: doc.cycles,
    };
  } finally {
    host.stop(true);
  }
}

export async function checkZoneReplicationSocketCapture(capturePath) {
  if (typeof capturePath !== "string" || !capturePath) {
    throw Error("Expected CAPTURE_JSON path");
  }
  const { readFile: rf } = await import("node:fs/promises");
  const text = await rf(pathResolve(capturePath), "utf8");
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw Error("Invalid CAPTURE_JSON");
  }
  return checkZoneReplicationSocket(doc);
}

function runWireFixtures() {
  assert.throws(() => rowsFromDecodedView(null), /view\.rows/);
  const enc = codec();
  const mini = requireCapture({
    cycles: 1,
    frames: [
      { entities: [{ id: "dock/guard", position: [0, 0, 0], visible: true }] },
      { entities: [{ id: "dock/guard", position: [1, 0, 0], visible: true }] },
    ],
  });
  const { toNum } = assignIds(mini.frames);
  const rows = rowsFromFrame(
    {
      entities: [{ id: "dock/guard", position: [0, 0, 0], visible: true }],
    },
    toNum,
    "dock",
  );
  const bytes = buildStateBytes(enc, { rev: 1, rows }, 0, 1);
  assert.equal(bytes[0] !== 0x7b, true);
  const dec = codec();
  const msg = dec.decode(bytes);
  assert.equal(msg.type, "state");
  assert.equal(Object.hasOwn(msg.view.rows[0], "secret"), false);
  const peer = peerReplica("wire-check", { allowlist: PUBLIC_FIELDS });
  peer.r.apply({ rev: 1, rows: rowsFromDecodedView(msg.view) }, 0);
  assert.equal(Object.hasOwn(peer.r.get(rows[0][0]).properties, "secret"), false);
  peer.r.dispose();
}

const invoked =
  import.meta.main ||
  (typeof Bun !== "undefined" &&
    process.argv[1] &&
    process.argv[1].endsWith("zone-socket.mjs"));

if (invoked) {
  const capturePath = process.argv[2];
  if (!capturePath) {
    console.error("Usage: bun qa/zone-socket.mjs CAPTURE_JSON");
    process.exitCode = 1;
  } else {
    const deadline = setTimeout(() => {
      console.error("zone-socket timeout");
      process.exit(1);
    }, DEADLINE_MS);
    try {
      runWireFixtures();
      const summary = await checkZoneReplicationSocketCapture(capturePath);
      console.log(JSON.stringify(summary));
    } catch (error) {
      console.error(error.message || error);
      process.exitCode = 1;
    } finally {
      clearTimeout(deadline);
    }
  }
}