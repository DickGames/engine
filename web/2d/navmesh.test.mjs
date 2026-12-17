import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createNavMesh } from "./navmesh.mjs";

function assertPathInWalkable(nav, path, samplesPerSegment = 10) {
  assert.ok(path.length >= 1, "path must not be empty");
  for (let i = 0; i < path.length; i++) {
    assert.notEqual(
      nav.locate(path[i]),
      null,
      `waypoint ${i} (${path[i]}) must be walkable`
    );
  }
  for (let i = 0; i < path.length - 1; i++) {
    const [x1, y1] = path[i];
    const [x2, y2] = path[i + 1];
    for (let s = 1; s < samplesPerSegment; s++) {
      const t = s / samplesPerSegment;
      const sample = [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
      assert.notEqual(
        nav.locate(sample),
        null,
        `segment ${i} sample (${sample}) must stay inside walkable space`
      );
    }
  }
}

describe("createNavMesh", () => {
  it("routes through an L corridor (mixed CCW/CW and partial shared edge) without cutting the corner", () => {
    const nav = createNavMesh([
      // CCW horizontal leg
      {
        id: "bottom",
        points: [
          [0, 0],
          [10, 0],
          [10, 2],
          [0, 2],
        ],
      },
      // CW vertical leg sharing partial edge [(8, 2), (10, 2)]
      {
        id: "right",
        points: [
          [8, 2],
          [8, 10],
          [10, 10],
          [10, 2],
        ],
      },
    ]);

    assert.equal(nav.locate([1, 1]), "bottom");
    assert.equal(nav.locate([9, 9]), "right");
    assert.equal(nav.locate([4, 6]), null);

    const path = nav.route([1, 1], [9, 9]);
    assert.deepEqual(path[0], [1, 1]);
    assert.deepEqual(path[path.length - 1], [9, 9]);
    assert.ok(path.length >= 3, "L-corridor path must bend through the portal");
    assertPathInWalkable(nav, path);
  });

  it("handles gaps and explicit links (bidirectional default and one-way)", () => {
    const regions = [
      {
        id: "west",
        points: [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
        ],
      },
      {
        id: "east",
        points: [
          [6, 0],
          [10, 0],
          [10, 4],
          [6, 4],
        ],
      },
    ];

    // No link: gap is unreachable.
    const disconnected = createNavMesh(regions);
    assert.deepEqual(disconnected.route([1, 2], [9, 2]), []);

    // Bidirectional link (default).
    const bridged = createNavMesh(regions, [
      { from: "west", to: "east", a: [4, 2], b: [6, 2] },
    ]);
    assert.deepEqual(bridged.route([1, 2], [9, 2]), [
      [1, 2],
      [4, 2],
      [6, 2],
      [9, 2],
    ]);
    assert.deepEqual(bridged.route([9, 2], [1, 2]), [
      [9, 2],
      [6, 2],
      [4, 2],
      [1, 2],
    ]);

    // One-way link.
    const oneWay = createNavMesh(regions, [
      { from: "west", to: "east", a: [4, 2], b: [6, 2], bidirectional: false },
    ]);
    assert.deepEqual(oneWay.route([1, 2], [9, 2]), [
      [1, 2],
      [4, 2],
      [6, 2],
      [9, 2],
    ]);
    assert.deepEqual(oneWay.route([9, 2], [1, 2]), []);

    // Multiple links: Dijkstra chooses the shorter crossing.
    const twoBridges = createNavMesh(regions, [
      { from: "west", to: "east", a: [4, 0.5], b: [6, 0.5] },
      { from: "west", to: "east", a: [4, 3.5], b: [6, 3.5] },
    ]);
    assert.deepEqual(twoBridges.route([1, 3.5], [9, 3.5]), [
      [1, 3.5],
      [4, 3.5],
      [6, 3.5],
      [9, 3.5],
    ]);
  });

  it("handles boundaries, shared edges, vertices, zero-length routes, and vertex-only touches", () => {
    const nav = createNavMesh([
      {
        id: "a",
        points: [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
        ],
      },
      {
        id: "b",
        points: [
          [4, 0],
          [8, 0],
          [8, 4],
          [4, 4],
        ],
      },
      // Touches "b" only at vertex (8, 4) — no shared edge portal should be inferred.
      {
        id: "diag",
        points: [
          [8, 4],
          [12, 4],
          [12, 8],
          [8, 8],
        ],
      },
    ]);

    // Outer boundary & corner vertices are walkable.
    assert.equal(nav.locate([0, 0]), "a");
    assert.equal(nav.locate([4, 2]), "a");
    assert.equal(nav.locate([8, 0]), "b");
    assert.equal(nav.locate([-0.01, 2]), null);

    // Same-point route returns single endpoint.
    assert.deepEqual(nav.route([2, 2], [2, 2]), [[2, 2]]);

    // Route starting on shared edge into "b" goes directly.
    assert.deepEqual(nav.route([4, 2], [7, 2]), [
      [4, 2],
      [7, 2],
    ]);

    // Straight route across shared edge collapses collinear portal midpoint.
    assert.deepEqual(nav.route([1, 2], [7, 2]), [
      [1, 2],
      [7, 2],
    ]);

    // Vertex-only touch is not a valid portal.
    assert.deepEqual(nav.route([6, 2], [10, 6]), []);

    // Endpoints outside walkable space return [].
    assert.deepEqual(nav.route([-1, 2], [2, 2]), []);
    assert.deepEqual(nav.route([2, 2], [20, 2]), []);
  });

  it("supports dynamic setEnabled, revision getter, rerouting, and shared-edge boundary fallback", () => {
    const nav = createNavMesh(
      [
        {
          id: "start",
          points: [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 4],
          ],
        },
        {
          id: "bridge",
          points: [
            [4, 0],
            [8, 0],
            [8, 4],
            [4, 4],
          ],
        },
        {
          id: "goal",
          points: [
            [8, 0],
            [12, 0],
            [12, 4],
            [8, 4],
          ],
        },
        {
          id: "detour",
          points: [
            [4, 6],
            [8, 6],
            [8, 10],
            [4, 10],
          ],
        },
      ],
      [
        { from: "start", to: "detour", a: [3, 4], b: [4, 7] },
        { from: "detour", to: "goal", a: [8, 7], b: [9, 4] },
      ]
    );

    const desc = Object.getOwnPropertyDescriptor(nav, "revision");
    assert.equal(typeof desc?.get, "function");
    assert.equal(nav.revision, 0);

    // Direct corridor is shorter than detour.
    assert.deepEqual(nav.route([2, 2], [10, 2]), [
      [2, 2],
      [10, 2],
    ]);

    // No-op setEnabled does not increment revision.
    nav.setEnabled("bridge", true);
    assert.equal(nav.revision, 0);

    // Disabling bridge increments revision and forces reroute via detour links.
    nav.setEnabled("bridge", false);
    assert.equal(nav.revision, 1);
    assert.equal(nav.locate([6, 2]), null);
    // Shared edge [4, 2] still belongs to enabled "start".
    assert.equal(nav.locate([4, 2]), "start");
    // Shared edge [8, 2] still belongs to enabled "goal".
    assert.equal(nav.locate([8, 2]), "goal");

    const rerouted = nav.route([2, 2], [10, 2]);
    assert.deepEqual(rerouted, [
      [2, 2],
      [3, 4],
      [4, 7],
      [8, 7],
      [9, 4],
      [10, 2],
    ]);

    // Disabling detour too makes goal unreachable.
    nav.setEnabled("detour", false);
    assert.equal(nav.revision, 2);
    assert.deepEqual(nav.route([2, 2], [10, 2]), []);

    // Re-enabling bridge restores direct path.
    nav.setEnabled("bridge", true);
    assert.equal(nav.revision, 3);
    assert.deepEqual(nav.route([2, 2], [10, 2]), [
      [2, 2],
      [10, 2],
    ]);
  });

  it("is deterministic and isolates internal state from caller mutations", () => {
    const ptsA = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ];
    const ptsB = [
      [4, 0],
      [8, 0],
      [8, 4],
      [4, 4],
    ];
    const nav = createNavMesh([
      { id: "a", points: ptsA },
      { id: "b", points: ptsB },
    ]);

    // Mutate input after creation.
    ptsA[0][0] = 999;
    assert.equal(nav.locate([1, 1]), "a");

    const p1 = nav.route([1, 1], [7, 3]);
    const p2 = nav.route([1, 1], [7, 3]);
    assert.deepEqual(p1, p2);

    // Mutating returned path does not affect subsequent calls.
    p1[0][0] = -999;
    assert.deepEqual(nav.route([1, 1], [7, 3]), p2);
  });

  it("validates inputs strictly", () => {
    assert.throws(() => createNavMesh(null), TypeError);
    assert.throws(() => createNavMesh([], null), TypeError);
    assert.throws(
      () =>
        createNavMesh([
          {
            id: "",
            points: [
              [0, 0],
              [1, 0],
              [0, 1],
            ],
          },
        ]),
      TypeError
    );
    // Duplicate region ID.
    assert.throws(
      () =>
        createNavMesh([
          {
            id: "dup",
            points: [
              [0, 0],
              [1, 0],
              [0, 1],
            ],
          },
          {
            id: "dup",
            points: [
              [2, 0],
              [3, 0],
              [2, 1],
            ],
          },
        ]),
      RangeError
    );
    // Non-convex L-polygon.
    assert.throws(
      () =>
        createNavMesh([
          {
            id: "concave",
            points: [
              [0, 0],
              [4, 0],
              [4, 2],
              [2, 2],
              [2, 4],
              [0, 4],
            ],
          },
        ]),
      RangeError
    );
    // Degenerate zero-area polygon.
    assert.throws(
      () =>
        createNavMesh([
          {
            id: "line",
            points: [
              [0, 0],
              [2, 0],
              [4, 0],
            ],
          },
        ]),
      RangeError
    );
    // Non-finite coordinate.
    assert.throws(
      () =>
        createNavMesh([
          {
            id: "badpt",
            points: [
              [0, 0],
              [NaN, 0],
              [0, 1],
            ],
          },
        ]),
      TypeError
    );
    // Unknown link region.
    assert.throws(
      () =>
        createNavMesh(
          [
            {
              id: "only",
              points: [
                [0, 0],
                [2, 0],
                [0, 2],
              ],
            },
          ],
          [{ from: "only", to: "missing", a: [1, 0], b: [2, 0] }]
        ),
      RangeError
    );

    const nav = createNavMesh([
      {
        id: "r",
        points: [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ],
      },
    ]);
    assert.throws(() => nav.setEnabled("missing", false), RangeError);
    assert.throws(() => nav.setEnabled("r", "false"), TypeError);
    assert.throws(() => nav.locate([Infinity, 0]), TypeError);
    assert.throws(() => nav.route([0, 0], [1]), TypeError);
  });
});
