import test from "node:test";
import assert from "node:assert/strict";
import { createRig } from "../web/2d/rig.mjs";
import { createAnimationGraph } from "../web/2d/animation-graph.mjs";
import { applyRigPose, importRig2d } from "./rig2d.mjs";

const EPS = 1e-9;

function near(a, b, eps = EPS) {
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);
}

function sample(extra = {}) {
  return {
    bones: [
      { id: "root", x: 0, y: 0, angle: 0, length: 40 },
      { id: "arm", parent: "root", x: 40, y: 0, angle: 0, length: 30 },
    ],
    slots: [{ id: "weapon", bone: "arm", x: 30, y: 0 }],
    mesh: [
      [
        { bone: "root", x: 0, y: 0, weight: 1 },
        { bone: "arm", x: 0, y: 0, weight: 1 },
      ],
    ],
    clips: {
      idle: {
        duration: 100,
        loop: true,
        keys: [
          { time: 0, values: { "arm.angle": 0 } },
          { time: 100, values: { "arm.angle": 0 } },
        ],
        events: [],
      },
      attack: {
        duration: 100,
        loop: false,
        keys: [
          { time: 0, values: { "arm.angle": 0 } },
          { time: 100, values: { "arm.angle": Math.PI / 2 } },
        ],
        events: [{ time: 40, name: "hit" }],
      },
    },
    initial: "idle",
    ...extra,
  };
}

test("imports serializable asset; pose, attack event, and attach work on real APIs", () => {
  const asset = importRig2d(JSON.stringify(sample()));
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(asset))), JSON.stringify(asset));

  const rig = createRig(asset.bones);
  const graph = createAnimationGraph(asset.clips, asset.initial);
  assert.equal(graph.state, "idle");

  graph.play("attack");
  assert.deepEqual(graph.advance(30).events, []);
  const mid = graph.advance(20);
  assert.deepEqual(mid.events, ["hit"]);
  near(mid.pose["arm.angle"], (Math.PI / 2) * 0.5);

  applyRigPose(rig, mid.pose);
  const joint = rig.joint("arm");
  near(joint.angle, Math.PI / 4);

  const slot = asset.slots[0];
  assert.equal(slot.id, "weapon");
  const tip = rig.attach(slot.bone, slot.x, slot.y);
  near(tip.x, 40 + 30 * Math.cos(Math.PI / 4));
  near(tip.y, 30 * Math.sin(Math.PI / 4));

  const skinned = rig.skin(asset.mesh);
  near(skinned[0].x, 20);
  near(skinned[0].y, 0);
});

test("rejects invalid assets", () => {
  assert.throws(() => importRig2d("{"), SyntaxError);
  assert.throws(() => importRig2d(null), TypeError);
  assert.throws(() => importRig2d({ bones: [] }), TypeError);
  assert.throws(
    () =>
      importRig2d(
        sample({
          bones: [{ id: "a", parent: "missing", x: 0, y: 0, angle: 0, length: 1 }],
        }),
      ),
    RangeError,
  );
  assert.throws(
    () => importRig2d(sample({ slots: [{ id: "w", bone: "ghost", x: 0, y: 0 }] })),
    /Unknown slot bone/,
  );
  assert.throws(
    () =>
      importRig2d(
        sample({
          mesh: [[{ bone: "ghost", x: 0, y: 0, weight: 1 }]],
        }),
      ),
    /Unknown bone/,
  );
  assert.throws(
    () =>
      importRig2d(
        sample({
          clips: {
            idle: {
              duration: 10,
              keys: [{ time: 0, values: { "ghost.angle": 1 } }],
              events: [],
            },
          },
        }),
      ),
    /Unknown bone in pose/,
  );
  assert.throws(() => importRig2d(sample({ initial: "missing" })), RangeError);
  assert.throws(
    () =>
      importRig2d(
        sample({
          clips: {
            idle: {
              duration: 10,
              keys: [{ time: 0, values: { "arm.twist": 1 } }],
              events: [],
            },
          },
        }),
      ),
    /Unknown bone property/,
  );
});
