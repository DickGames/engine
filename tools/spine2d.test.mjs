import test from "node:test";
import assert from "node:assert/strict";
import { createRig } from "../web/2d/rig.mjs";
import { createAnimationGraph } from "../web/2d/animation-graph.mjs";
import { applyRigPose } from "./rig2d.mjs";
import { importSpine2d } from "./spine2d.mjs";

const EPS = 1e-9;

function near(a, b, eps = EPS) {
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);
}

function sampleSpine(extra = {}) {
  return {
    skeleton: { spine: "4.1.0", fps: 30 },
    bones: [
      { name: "root", x: 10, y: 20, rotation: 90, length: 40 },
      { name: "arm", parent: "root", x: 40, y: 0, rotation: -90, length: 30 },
    ],
    slots: [
      { name: "weapon", bone: "arm", attachment: "blade" },
      { name: "badge", bone: "root" },
    ],
    skins: [
      {
        name: "default",
        attachments: {
          weapon: { blade: { x: 30, y: 5 } },
        },
      },
    ],
    animations: {
      idle: {
        bones: {
          arm: {
            rotate: [
              { time: 0, angle: 0, curve: "linear" },
              { time: 0.5, angle: 0 },
            ],
          },
        },
      },
      swing: {
        bones: {
          root: {
            translate: [
              { time: 0, x: 0, y: 0 },
              { time: 0.5, x: 20, y: -10 },
              { time: 1.0, x: 20, y: -10 },
            ],
          },
          arm: {
            rotate: [
              { time: 0, value: 0 },
              { time: 1.0, value: 90 },
            ],
          },
        },
        events: [{ time: 0.4, name: "hit" }],
      },
    },
    ...extra,
  };
}

test("imports Spine JSON into rig2d asset and drives createRig + animation graph", () => {
  const asset = importSpine2d(JSON.stringify(sampleSpine()));
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(asset))), JSON.stringify(asset));
  assert.equal(asset.initial, "idle");
  near(asset.bones[0].angle, Math.PI / 2);
  near(asset.bones[1].angle, -Math.PI / 2);
  assert.deepEqual(asset.slots, [
    { id: "weapon", bone: "arm", x: 30, y: 5 },
    { id: "badge", bone: "root", x: 0, y: 0 },
  ]);

  const rig = createRig(asset.bones);
  const setupArm = rig.joint("arm");
  near(setupArm.x, 10);
  near(setupArm.y, 60);
  near(setupArm.angle, 0);

  const graph = createAnimationGraph(asset.clips, asset.initial);
  assert.equal(graph.state, "idle");

  graph.play("swing");
  assert.deepEqual(graph.advance(300).events, []);
  const mid = graph.advance(200);
  assert.deepEqual(mid.events, ["hit"]);
  near(mid.pose["root.x"], 30);
  near(mid.pose["root.y"], 10);
  near(mid.pose["arm.angle"], -Math.PI / 4);

  applyRigPose(rig, mid.pose);
  const arm = rig.joint("arm");
  near(arm.x, 30);
  near(arm.y, 50);
  near(arm.angle, Math.PI / 4);

  const weapon = asset.slots[0];
  const tip = rig.attach(weapon.bone, weapon.x, weapon.y);
  near(tip.x, 30 + 25 * Math.SQRT1_2);
  near(tip.y, 50 + 35 * Math.SQRT1_2);

  // Verify multi-channel interpolation on intermediate timestamp (250 ms)
  graph.seek(250);
  const quarter = graph.sample();
  near(quarter["root.x"], 20);
  near(quarter["root.y"], 15);
  near(quarter["arm.angle"], (-3 * Math.PI) / 8);
});

test("accepts empty constraints, default bone transforms, and Spine 3.x skin map", () => {
  const asset = importSpine2d(
    sampleSpine({
      ik: [],
      transform: [],
      path: [],
      physics: [],
      bones: [
        {
          name: "root",
          scaleX: 1,
          scaleY: 1,
          shearX: 0,
          shearY: 0,
          transform: "normal",
        },
        { name: "arm", parent: "root", x: 20, y: 0, length: 10 },
      ],
      skins: { default: { weapon: { blade: { x: 10, y: -2 } } } },
    }),
  );
  assert.deepEqual(asset.slots[0], { id: "weapon", bone: "arm", x: 10, y: -2 });
});

test("bakes stepped rotate/translate with exact endpoints and hold under rig playback", () => {
  const asset = importSpine2d(
    sampleSpine({
      animations: {
        hold: {
          bones: {
            arm: {
              rotate: [
                { time: 0, value: 0, curve: "stepped" },
                { time: 1, value: 90 },
              ],
            },
            root: {
              translate: [
                { time: 0, x: 0, y: 0, curve: "stepped" },
                { time: 1, x: 40, y: -20 },
              ],
            },
          },
          events: [
            { time: 0.5, name: "tick" },
            { time: 0.5, name: "accent" },
          ],
        },
      },
    }),
  );
  const clip = asset.clips.hold;
  assert.deepEqual(
    clip.events.map((e) => e.name),
    ["accent", "tick"],
  );
  assert.ok(clip.keys.every((k) => Number.isFinite(k.time)));
  assert.ok(clip.keys.length >= 3);
  assert.ok(clip.keys.length <= 8);

  const setupArm = -Math.PI / 2;
  const endArm = setupArm + Math.PI / 2;
  const graph = createAnimationGraph(asset.clips, "hold");
  graph.play("hold");

  near(graph.sample()["arm.angle"], setupArm);
  near(graph.sample()["root.x"], 10);
  near(graph.sample()["root.y"], 20);

  graph.seek(500);
  near(graph.sample()["arm.angle"], setupArm);
  near(graph.sample()["root.x"], 10);
  near(graph.sample()["root.y"], 20);
  assert.deepEqual(graph.advance(0).events, []);

  graph.seek(1000);
  near(graph.sample()["arm.angle"], endArm);
  near(graph.sample()["root.x"], 50);
  near(graph.sample()["root.y"], 0);

  const rig = createRig(asset.bones);
  applyRigPose(rig, graph.sample());
  near(rig.joint("arm").angle, Math.PI / 2);
});

test("bakes normalized cubic Bezier rotate/translate within documented error bound", () => {
  const curve = [0, 1, 1, 0];
  const split = { curve: 0.25, c2: 0, c3: 0.75, c4: 1 };
  const asset = importSpine2d(
    sampleSpine({
      animations: {
        ease: {
          bones: {
            arm: {
              rotate: [
                { time: 0, value: 0, curve },
                { time: 1, value: 90 },
              ],
            },
            root: {
              translate: [
                { time: 0, x: 0, y: 0, ...split },
                { time: 1, x: 20, y: -10 },
              ],
            },
          },
        },
      },
    }),
  );
  const clip = asset.clips.ease;
  assert.ok(clip.keys.length >= 2);
  assert.ok(clip.keys.length <= 2 + 24 * 3);
  assert.ok(clip.keys.every((k) => Number.isFinite(k.time)));
  for (const k of clip.keys) {
    for (const v of Object.values(k.values)) assert.ok(Number.isFinite(v));
  }

  const setupArm = -Math.PI / 2;
  const endArm = setupArm + Math.PI / 2;
  const graph = createAnimationGraph(asset.clips, "ease");
  graph.play("ease");
  near(graph.sample()["arm.angle"], setupArm);
  graph.seek(1000);
  near(graph.sample()["arm.angle"], endArm);
  near(graph.sample()["root.x"], 30);
  near(graph.sample()["root.y"], 10);

  // Midpoint of [0,1,1,0]: solve cubic; linear would be 0.5, Bezier y differs.
  function bezierY(cx1, cy1, cx2, cy2, x) {
    let lo = 0;
    let hi = 1;
    const bx = (u) => {
      const t = 1 - u;
      return t * t * t * 0 + 3 * t * t * u * cx1 + 3 * t * u * u * cx2 + u * u * u * 1;
    };
    const by = (u) => {
      const t = 1 - u;
      return t * t * t * 0 + 3 * t * t * u * cy1 + 3 * t * u * u * cy2 + u * u * u * 1;
    };
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) * 0.5;
      if (bx(mid) < x) lo = mid;
      else hi = mid;
    }
    return by((lo + hi) * 0.5);
  }
  const yMid = bezierY(0, 1, 1, 0, 0.5);
  graph.seek(500);
  const expected = setupArm + (endArm - setupArm) * yMid;
  near(graph.sample()["arm.angle"], expected, 1e-4 * Math.abs(endArm - setupArm) + 1e-9);

  const yEase = bezierY(0.25, 0, 0.75, 1, 0.5);
  near(graph.sample()["root.x"], 10 + 20 * yEase, 1e-4 * 20 + 1e-9);
  near(graph.sample()["root.y"], 20 - 10 * yEase, 1e-4 * 10 + 1e-9);

  const rig = createRig(asset.bones);
  applyRigPose(rig, graph.sample());
  near(rig.joint("root").x, 10 + 20 * yEase, 1e-3);
});

test("maps uniform scale timeline to bone length with stepped and bezier curves", () => {
  const asset = importSpine2d(
    sampleSpine({
      animations: {
        stretch: {
          bones: {
            arm: {
              scale: [
                { time: 0, curve: "stepped" },
                { time: 0.5, x: 2, y: 2, curve: [0, 1, 1, 0] },
                { time: 1, x: 1, y: 1 },
              ],
            },
          },
        },
      },
    }),
  );
  const setupLen = 30;
  const graph = createAnimationGraph(asset.clips, "stretch");
  graph.play("stretch");
  near(graph.sample()["arm.length"], setupLen);
  graph.seek(250);
  near(graph.sample()["arm.length"], setupLen);
  graph.seek(750);
  const yMid = (() => {
    const cx1 = 0;
    const cy1 = 1;
    const cx2 = 1;
    const cy2 = 0;
    let lo = 0;
    let hi = 1;
    const bx = (u) => {
      const t = 1 - u;
      return 3 * t * t * u * cx1 + 3 * t * u * u * cx2 + u * u * u;
    };
    const by = (u) => {
      const t = 1 - u;
      return 3 * t * t * u * cy1 + 3 * t * u * u * cy2 + u * u * u;
    };
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) * 0.5;
      if (bx(mid) < 0.5) lo = mid;
      else hi = mid;
    }
    return by((lo + hi) * 0.5);
  })();
  const expectedLen = setupLen * (2 + (1 - 2) * yMid);
  near(graph.sample()["arm.length"], expectedLen, 1e-4 * setupLen + 1e-9);
  graph.seek(1000);
  near(graph.sample()["arm.length"], setupLen);

  const rig = createRig(asset.bones);
  applyRigPose(rig, graph.sample());
  near(rig.joint("arm").endX - rig.joint("arm").x, setupLen, 1e-6);
});

test("rejects malformed and unknown curves explicitly", () => {
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: {
              bones: { arm: { rotate: [{ time: 0, value: 0, curve: "bounce" }] } },
            },
          },
        }),
      ),
    /Unsupported Spine curve/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: {
              bones: {
                arm: { rotate: [{ time: 0, angle: 0, curve: [0.25, 0, 0.75] }] },
              },
            },
          },
        }),
      ),
    /Unsupported Spine curve/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: {
              bones: {
                arm: {
                  translate: [{ time: 0, x: 0, y: 0, curve: 0.25, c2: 0, c3: 0.75 }],
                },
              },
            },
          },
        }),
      ),
    /Unsupported Spine curve/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: {
              bones: {
                arm: {
                  rotate: [{ time: 0, value: 0, curve: [1.5, 0, 0.75, 1] }],
                },
              },
            },
          },
        }),
      ),
    /Unsupported Spine curve/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: {
              bones: {
                arm: {
                  rotate: [{ time: 0, value: 0, curve: [0.25, NaN, 0.75, 1] }],
                },
              },
            },
          },
        }),
      ),
    /Unsupported Spine curve/,
  );
});

test("rejects unsupported constraints explicitly", () => {
  for (const key of ["ik", "transform", "path", "physics"]) {
    assert.throws(
      () => importSpine2d(sampleSpine({ [key]: [{ name: "c1" }] })),
      new RegExp(`Unsupported Spine skeleton constraint: ${key}`),
    );
    assert.throws(
      () =>
        importSpine2d(
          sampleSpine({
            animations: {
              idle: { [key]: { c1: [{ time: 0 }] } },
            },
          }),
        ),
      new RegExp(`Unsupported Spine animation constraint: ${key}`),
    );
  }
});

test("rejects unsupported timelines, bone transforms, and invalid structure", () => {
  assert.throws(() => importSpine2d("{"), SyntaxError);
  assert.throws(() => importSpine2d(null), TypeError);
  assert.throws(() => importSpine2d(sampleSpine({ bones: [] })), TypeError);
  assert.throws(() => importSpine2d(sampleSpine({ animations: {} })), RangeError);
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          bones: [{ name: "root", scaleX: 2 }],
        }),
      ),
    /Unsupported Spine bone scale/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          bones: [{ name: "root", shearY: 10 }],
        }),
      ),
    /Unsupported Spine bone shear/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          bones: [{ name: "root", transform: "onlyTranslation" }],
        }),
      ),
    /Unsupported Spine bone transform mode/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: { bones: { arm: { scale: [{ time: 0, x: 2, y: 1 }] } } },
          },
        }),
      ),
    /non-uniform x\/y/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: { bones: { arm: { scale: [{ time: 0, x: -1, y: -1 }] } } },
          },
        }),
      ),
    /negative factor/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: { deform: { default: {} } },
          },
        }),
      ),
    /Unsupported Spine animation timeline: deform/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          bones: [{ name: "a", parent: "missing" }],
          slots: [],
          animations: { idle: {} },
        }),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          slots: [{ name: "weapon", bone: "ghost" }],
        }),
      ),
    /Unknown slot bone/,
  );
  assert.throws(
    () =>
      importSpine2d(
        sampleSpine({
          animations: {
            idle: { bones: { ghost: { rotate: [{ time: 0, value: 10 }] } } },
          },
        }),
      ),
    /Unknown bone in animation/,
  );
});
