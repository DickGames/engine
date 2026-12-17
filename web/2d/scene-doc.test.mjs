import test from "node:test";
import assert from "node:assert/strict";
import { expandScene } from "./scene-doc.mjs";

test("expands empty scene and applies full defaults", () => {
  assert.deepStrictEqual(expandScene({ version: 1, prefabs: {}, nodes: [] }), []);

  const nodes = expandScene({
    version: 1,
    nodes: [{ id: "root_1", x: -0, y: -0 }],
  });

  assert.deepStrictEqual(nodes, [
    {
      path: "root_1",
      parent: null,
      id: "root_1",
      x: 0,
      y: 0,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      width: 0,
      height: 0,
      visible: true,
      opacity: 1,
      tags: [],
      components: {},
    },
  ]);
  assert.equal(Object.is(nodes[0].x, 0), true);
  assert.equal(Object.is(nodes[0].y, 0), true);
});

test("flattens nested hierarchy parent-first with slash paths and allows same id under different parents", () => {
  const out = expandScene({
    version: 1,
    prefabs: {},
    nodes: [
      {
        id: "world",
        x: 10,
        children: [
          {
            id: "player",
            y: 20,
            children: [{ id: "sprite", width: 32, height: 48 }],
          },
          {
            id: "enemy-1",
            children: [{ id: "sprite", visible: false }],
          },
        ],
      },
      { id: "hud", opacity: 0.5 },
    ],
  });

  assert.deepStrictEqual(
    out.map((n) => ({ path: n.path, parent: n.parent, id: n.id })),
    [
      { path: "world", parent: null, id: "world" },
      { path: "world/player", parent: "world", id: "player" },
      { path: "world/player/sprite", parent: "world/player", id: "sprite" },
      { path: "world/enemy-1", parent: "world", id: "enemy-1" },
      { path: "world/enemy-1/sprite", parent: "world/enemy-1", id: "sprite" },
      { path: "hud", parent: null, id: "hud" },
    ]
  );
  assert.equal(out[2].width, 32);
  assert.equal(out[2].height, 48);
  assert.equal(out[4].visible, false);
  assert.equal(out[5].opacity, 0.5);
});

test("resolves recursive prefab chains, property overrides, component field merges, and nested children merge by id", () => {
  const doc = {
    version: 1,
    prefabs: {
      entity: {
        x: 1,
        y: 2,
        scaleX: 2,
        tags: ["entity"],
        components: {
          sprite: { src: "base.png", tint: "white", frame: { x: 0, y: 0, w: 16, h: 16 }, layers: [1, 2] },
          physics: { mass: 10, solid: true },
        },
        children: [
          {
            id: "shadow",
            opacity: 0.4,
            components: { sprite: { src: "shadow.png", blur: 2 } },
            children: [{ id: "glow", opacity: 0.2, x: 3 }],
          },
          { id: "hitbox", width: 10, height: 10 },
        ],
      },
      fire_fx: {
        components: { fx: { flame: true, intensity: 3 } },
      },
      enemy: {
        prefab: "entity",
        y: 20,
        tags: ["enemy", "hostile"],
        components: {
          sprite: { tint: "red", frame: { x: 16 }, layers: [3] },
          ai: { aggro: 5 },
        },
        children: [
          {
            id: "shadow",
            opacity: 0.6,
            children: [
              { id: "glow", x: 9 },
              { id: "spark", y: 4 },
            ],
          },
          { id: "weapon", x: 5 },
        ],
      },
    },
    nodes: [
      {
        id: "boss",
        prefab: "enemy",
        x: 100,
        components: {
          sprite: { tint: "gold", frame: { y: 32 } },
        },
        children: [
          { id: "hitbox", width: 24 },
          { id: "weapon", prefab: "fire_fx", y: 8 },
        ],
      },
    ],
  };

  const out = expandScene(doc);
  assert.deepStrictEqual(
    out.map((n) => n.path),
    [
      "boss",
      "boss/shadow",
      "boss/shadow/glow",
      "boss/shadow/spark",
      "boss/hitbox",
      "boss/weapon",
    ]
  );

  const byPath = new Map(out.map((n) => [n.path, n]));
  const boss = byPath.get("boss");
  assert.equal(boss.x, 100);
  assert.equal(boss.y, 20);
  assert.equal(boss.scaleX, 2);
  assert.deepStrictEqual(boss.tags, ["enemy", "hostile"]);
  assert.deepStrictEqual(boss.components, {
    sprite: {
      src: "base.png",
      tint: "gold",
      frame: { x: 16, y: 32, w: 16, h: 16 },
      layers: [3],
    },
    physics: { mass: 10, solid: true },
    ai: { aggro: 5 },
  });

  const shadow = byPath.get("boss/shadow");
  assert.equal(shadow.opacity, 0.6);
  assert.deepStrictEqual(shadow.components, { sprite: { src: "shadow.png", blur: 2 } });

  const glow = byPath.get("boss/shadow/glow");
  assert.equal(glow.opacity, 0.2);
  assert.equal(glow.x, 9);

  const hitbox = byPath.get("boss/hitbox");
  assert.equal(hitbox.width, 24);
  assert.equal(hitbox.height, 10);

  const weapon = byPath.get("boss/weapon");
  assert.equal(weapon.x, 5);
  assert.equal(weapon.y, 8);
  assert.deepStrictEqual(weapon.components, { fx: { flame: true, intensity: 3 } });
});

test("supports DAG prefab reuse and returns fully independent copies without mutating input", () => {
  const doc = {
    version: 1,
    prefabs: {
      leaf: {
        tags: ["shared"],
        components: { data: { nested: { count: 1 }, list: [1, 2] } },
      },
      pair: {
        children: [
          { id: "left", prefab: "leaf" },
          { id: "right", prefab: "leaf" },
        ],
      },
    },
    nodes: [
      { id: "a", prefab: "pair" },
      { id: "b", prefab: "pair" },
    ],
  };

  const snapshot = JSON.stringify(doc);
  const out = expandScene(doc);
  assert.equal(JSON.stringify(doc), snapshot);

  const aLeft = out.find((n) => n.path === "a/left");
  const aRight = out.find((n) => n.path === "a/right");
  const bLeft = out.find((n) => n.path === "b/left");

  aLeft.tags.push("mutated");
  aLeft.components.data.nested.count = 999;
  aLeft.components.data.list.push(3);

  assert.deepStrictEqual(aRight.tags, ["shared"]);
  assert.equal(aRight.components.data.nested.count, 1);
  assert.deepStrictEqual(aRight.components.data.list, [1, 2]);
  assert.deepStrictEqual(bLeft.tags, ["shared"]);
  assert.equal(bLeft.components.data.nested.count, 1);
  assert.equal(JSON.stringify(doc), snapshot);

  doc.prefabs.leaf.tags.push("after");
  doc.prefabs.leaf.components.data.nested.count = 42;
  assert.deepStrictEqual(bLeft.tags, ["shared"]);
  assert.equal(bLeft.components.data.nested.count, 1);
});

test("validates all prefabs including unused ones", () => {
  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: { unused: { prefab: "missing" } },
        nodes: [],
      }),
    /missing prefab/i
  );

  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: { unused: { id: "not_allowed" } },
        nodes: [],
      }),
    /unknown field "id"/i
  );

  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: { unused: { bogus: 123 } },
        nodes: [],
      }),
    /unknown field/i
  );

  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: {
          unused: { children: [{ id: "dup" }, { id: "dup" }] },
        },
        nodes: [],
      }),
    /duplicate sibling id/i
  );
});

test("detects direct, mutual, and child-instantiation prefab cycles", () => {
  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: { a: { prefab: "a" } },
        nodes: [],
      }),
    /circular/i
  );

  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: { a: { prefab: "b" }, b: { prefab: "a" } },
        nodes: [],
      }),
    /circular/i
  );

  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: {
          a: { children: [{ id: "c", prefab: "b" }] },
          b: { children: [{ id: "d", prefab: "a" }] },
        },
        nodes: [],
      }),
    /circular/i
  );
});

test("rejects missing refs, duplicate sibling IDs, bad IDs, unknown fields, and invalid types", () => {
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", prefab: "nope" }] }),
    /missing prefab/i
  );

  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a" }, { id: "a" }] }),
    /duplicate sibling id/i
  );

  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: {},
        nodes: [{ id: "root", children: [{ id: "x" }, { id: "x" }] }],
      }),
    /duplicate sibling id/i
  );

  for (const badId of ["", "1abc", "Upper", "_lead", "-lead", "a/b", "a.b", "a b"]) {
    assert.throws(
      () => expandScene({ version: 1, prefabs: {}, nodes: [{ id: badId }] }),
      /must match/i
    );
  }

  assert.throws(() => expandScene({ version: 2, prefabs: {}, nodes: [] }), /version/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [], extra: 1 }), /unknown/i);
  assert.throws(() => expandScene({ version: 1, prefabs: null, nodes: [] }), /plain object/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: {} }), /array/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", foo: 1 }] }), /unknown/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", x: NaN }] }), /finite/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", width: -1 }] }), />= 0/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", opacity: 1.5 }] }), /between 0 and 1/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", visible: 1 }] }), /boolean/i);
  assert.throws(() => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", tags: [1] }] }), /string/i);
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", components: { c: [] } }] }),
    /JSON object/i
  );
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [{ id: "a", components: { c: { d: new Date() } } }] }),
    /valid JSON/i
  );
});

test("rejects unsafe keys, prototype pollution attempts, and non-plain objects", () => {
  const protoPrefabDoc = JSON.parse(
    '{"version":1,"prefabs":{"__proto__":{"x":1}},"nodes":[]}'
  );
  assert.throws(() => expandScene(protoPrefabDoc), /unsafe key/i);

  const ctorPrefabDoc = { version: 1, prefabs: { constructor: { x: 1 } }, nodes: [] };
  assert.throws(() => expandScene(ctorPrefabDoc), /unsafe key/i);

  const protoCompDoc = JSON.parse(
    '{"version":1,"prefabs":{},"nodes":[{"id":"a","components":{"sprite":{"__proto__":{"polluted":true}}}}]}'
  );
  assert.throws(() => expandScene(protoCompDoc), /unsafe key/i);
  assert.equal(({}).polluted, undefined);

  const ctorCompDoc = {
    version: 1,
    prefabs: {},
    nodes: [{ id: "a", components: { prototype: { x: 1 } } }],
  };
  assert.throws(() => expandScene(ctorCompDoc), /unsafe key/i);

  const badProtoNode = Object.create({ x: 1 });
  badProtoNode.id = "a";
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [badProtoNode] }),
    /plain object/i
  );

  const symNode = { id: "a", [Symbol("s")]: 1 };
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [symNode] }),
    /symbol/i
  );

  const nullProtoDoc = Object.assign(Object.create(null), {
    version: 1,
    prefabs: Object.create(null),
    nodes: [Object.assign(Object.create(null), { id: "ok", x: 5 })],
  });
  const res = expandScene(nullProtoDoc);
  assert.equal(res.length, 1);
  assert.equal(res[0].x, 5);
});

test("enforces depth, prefab chain, JSON depth, and expansion size limits", () => {
  // Node nesting depth > 32
  let deep = { id: "n33" };
  for (let i = 32; i >= 0; i--) {
    deep = { id: `n${i}`, children: [deep] };
  }
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: [deep] }),
    /max depth/i
  );

  // Prefab inheritance chain > 32
  const chainPrefabs = { p0: { x: 1 } };
  for (let i = 1; i <= 33; i++) {
    chainPrefabs[`p${i}`] = { prefab: `p${i - 1}` };
  }
  assert.throws(
    () => expandScene({ version: 1, prefabs: chainPrefabs, nodes: [] }),
    /chain/i
  );

  // Exponential prefab expansion bomb (even if unused)
  const bombPrefabs = { p0: { x: 1 } };
  for (let i = 1; i <= 14; i++) {
    bombPrefabs[`p${i}`] = {
      children: [
        { id: "l", prefab: `p${i - 1}` },
        { id: "r", prefab: `p${i - 1}` },
      ],
    };
  }
  assert.throws(
    () => expandScene({ version: 1, prefabs: bombPrefabs, nodes: [] }),
    /max node limit/i
  );

  // Too many root nodes
  const manyNodes = [];
  for (let i = 0; i < 4097; i++) {
    manyNodes.push({ id: `n${i}` });
  }
  assert.throws(
    () => expandScene({ version: 1, prefabs: {}, nodes: manyNodes }),
    /max node limit/i
  );

  // Circular component object
  const circular = {};
  circular.self = circular;
  assert.throws(
    () =>
      expandScene({
        version: 1,
        prefabs: {},
        nodes: [{ id: "a", components: { bad: circular } }],
      }),
    /circular/i
  );
});
