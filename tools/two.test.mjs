import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runTwo } from "./two.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PNG_MAGIC = "89504e470d0a1a0a";

async function makeProject(t) {
  const root = await mkdtemp(join(tmpdir(), "two-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "web/2d"), { recursive: true });
  await mkdir(join(root, "examples/demo"), { recursive: true });
  for (const name of ["tap.mjs", "commands.mjs", "canvas.mjs", "board.mjs"]) {
    const src = await readFile(join(REPO_ROOT, "web/2d", name), "utf8");
    await writeFile(join(root, "web/2d", name), src);
  }
  await writeFile(join(root, "web/2d/webgl2.mjs"), "export const backend = 'webgl2';\n");
  await writeFile(join(root, "web/2d/webgpu.mjs"), "export const backend = 'webgpu';\n");
  await writeFile(join(root, "web/extra.mjs"), "export const extra = 1;\n");
  await writeFile(
    join(root, "examples/demo/helper.mjs"),
    "export const PALETTE = [[240, 180, 40, 255], [60, 200, 140, 255]];\n",
  );
  return root;
}

const MICRO_GAME = `
import { createTap } from "../../web/2d/tap.mjs";
import { createCommands } from "../../web/2d/commands.mjs";
import { createCanvas } from "../../web/2d/canvas.mjs";
import { PALETTE } from "./helper.mjs";

const canvas = document.getElementById("game");
const atlas = document.createElement("canvas");
atlas.width = 2;
atlas.height = 1;
const actx = atlas.getContext("2d");
const img = actx.createImageData(2, 1);
img.data.set(PALETTE[0], 0);
img.data.set(PALETTE[1], 4);
actx.putImageData(img, 0, 0);

const renderer = createCanvas(canvas, atlas);
const commands = createCommands(16);
const taps = [];
let restarts = 0;

function draw() {
  commands.reset();
  const u = (taps.length % 2) * 0.5;
  commands.sprite(20, 20, 80, 60, u, 0, 0.5, 1, 1);
  renderer.draw(commands);
}

createTap(canvas, (x, y) => {
  taps.push({ x: Math.round(x), y: Math.round(y) });
  draw();
});

globalThis.game = {
  state() {
    return { width: canvas.width, height: canvas.height, taps: taps.slice(), restarts };
  },
  restart() {
    taps.length = 0;
    restarts++;
    draw();
  },
};

draw();
`;

test("inspect and build bundle .mjs and .ts into offline HTML with sizes and imports", async (t) => {
  const root = await makeProject(t);
  await writeFile(join(root, "examples/demo/main.mjs"), MICRO_GAME);

  const inspected = await runTwo(root, {
    op: "inspect",
    entry: "examples/demo/main.mjs",
    out: "dist/demo",
    micro: true,
  });
  assert.equal(inspected.op, "inspect");
  assert.equal(inspected.micro, true);
  assert.deepEqual(inspected.imports, [
    "examples/demo/helper.mjs",
    "web/2d/canvas.mjs",
    "web/2d/commands.mjs",
    "web/2d/tap.mjs",
  ]);
  assert.ok(inspected.sizes.raw > 0);
  assert.ok(inspected.sizes.gzip > 0);
  assert.ok(inspected.sizes.brotli > 0);
  assert.deepEqual(inspected.files, {});

  await writeFile(
    join(root, "examples/demo/main.ts"),
    `import { PALETTE } from "./helper.mjs";\n` +
      `const count: number = PALETTE.length;\n` +
      `globalThis.game = { state: (): { count: number } => ({ count }) };\n`,
  );
  const built = await runTwo(root, {
    op: "build",
    entry: "examples/demo/main.ts",
    out: "dist/ts",
    micro: true,
  });
  assert.equal(built.files.html, "dist/ts/index.html");
  assert.equal(built.files.report, "dist/ts/report.json");
  const html = await readFile(join(root, "dist/ts/index.html"), "utf8");
  assert.match(html, /<canvas id="game" width="320" height="180"><\/canvas>/);
  assert.match(html, /#0b132b/);
  assert.doesNotMatch(html, /https?:\/\//);
  const diskReport = JSON.parse(await readFile(join(root, "dist/ts/report.json"), "utf8"));
  assert.deepEqual(diskReport, built);
});

test("micro mode rejects disallowed web, non-example, and external imports", async (t) => {
  const root = await makeProject(t);
  await mkdir(join(root, "lib"), { recursive: true });
  await writeFile(join(root, "lib/heavy.mjs"), "export const heavy = true;\n");

  const disallowed = [
    ["webgl2.mjs", 'import { backend } from "../../web/2d/webgl2.mjs"; console.log(backend);\n', /Micro mode disallows import: web\/2d\/webgl2\.mjs/],
    ["webgpu.mjs", 'import { backend } from "../../web/2d/webgpu.mjs"; console.log(backend);\n', /Micro mode disallows import: web\/2d\/webgpu\.mjs/],
    ["board.mjs", 'import { createBoard } from "../../web/2d/board.mjs"; console.log(createBoard);\n', /Micro mode disallows import: web\/2d\/board\.mjs/],
    ["extra.mjs", 'import { extra } from "../../web/extra.mjs"; console.log(extra);\n', /Micro mode disallows import: web\/extra\.mjs/],
    ["non-example.mjs", 'import { heavy } from "../../lib/heavy.mjs"; console.log(heavy);\n', /Micro mode disallows import: lib\/heavy\.mjs/],
    ["remote.mjs", 'import "https://example.com/lib.mjs";\n', /External or bare imports are disallowed/],
    ["bare.mjs", 'import "esbuild";\n', /External or bare imports are disallowed/],
  ];

  for (const [name, code, pattern] of disallowed) {
    const entry = "examples/demo/" + name;
    await writeFile(join(root, entry), code);
    await assert.rejects(
      runTwo(root, { op: "inspect", entry, out: "dist/neg", micro: true }),
      pattern,
    );
  }

  const nonMicro = await runTwo(root, {
    op: "inspect",
    entry: "examples/demo/webgl2.mjs",
    out: "dist/full",
    micro: false,
  });
  assert.deepEqual(nonMicro.imports, ["web/2d/webgl2.mjs"]);
});

test("rejects bad ops, actions, outside paths, and symlinks", async (t) => {
  const root = await makeProject(t);
  await writeFile(join(root, "examples/demo/main.mjs"), MICRO_GAME);

  await assert.rejects(
    runTwo(root, { op: "bogus", entry: "examples/demo/main.mjs", out: "dist/x" }),
    /Unknown op/,
  );
  await assert.rejects(
    runTwo(root, { op: "inspect", entry: "../outside.mjs", out: "dist/x" }),
    /outside project|project-relative/,
  );
  await assert.rejects(
    runTwo(root, { op: "build", entry: "examples/demo/main.mjs", out: "../escape" }),
    /outside project|project-relative/,
  );
  await assert.rejects(
    runTwo(root, { op: "build", entry: "examples/demo/main.mjs", out: "." }),
    /outside project/,
  );
  await assert.rejects(
    runTwo(root, { op: "inspect", entry: "examples/demo/main.js", out: "dist/x" }),
    /\.mjs or \.ts/,
  );
  await assert.rejects(
    runTwo(root, { op: "run", entry: "examples/demo/main.mjs", out: "dist/x", actions: [{ x: "no", y: 1 }] }),
    /Invalid action/,
  );
  await assert.rejects(
    runTwo(root, { op: "run", entry: "examples/demo/main.mjs", out: "dist/x", actions: [{ restart: false }] }),
    /Invalid action/,
  );

  await mkdir(join(root, "dist/sym"), { recursive: true });
  await symlink(join(root, "examples/demo/main.mjs"), join(root, "dist/sym/index.html"));
  await assert.rejects(
    runTwo(root, { op: "build", entry: "examples/demo/main.mjs", out: "dist/sym" }),
    /Symlinks are unsupported/,
  );
});

test("run, action, and snapshot execute in isolated Chrome and report state, URLs, and PNG", async (t) => {
  const root = await makeProject(t);
  await writeFile(
    join(root, "examples/demo/main.mjs"),
    MICRO_GAME + `\nfetch("https://example.invalid/ping").catch(() => {});\n`,
  );

  const ran = await runTwo(root, {
    op: "run",
    entry: "examples/demo/main.mjs",
    out: "dist/run",
    micro: true,
  });
  assert.deepEqual(ran.state, { width: 320, height: 180, taps: [], restarts: 0 });
  assert.ok(ran.urls.some((u) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(u)));
  assert.ok(ran.blockedUrls.includes("https://example.invalid/ping"));
  assert.equal(ran.files.png, undefined);

  const acted = await runTwo(root, {
    op: "action",
    entry: "examples/demo/main.mjs",
    out: "dist/action",
    micro: true,
    actions: [{ x: 160, y: 90 }, { restart: true }, { x: 40, y: 20 }],
  });
  assert.deepEqual(acted.state, {
    width: 320,
    height: 180,
    taps: [{ x: 40, y: 20 }],
    restarts: 1,
  });
  assert.equal(acted.files.png, "dist/action/snapshot.png");
  const actionPng = await readFile(join(root, "dist/action/snapshot.png"));
  assert.equal(actionPng.subarray(0, 8).toString("hex"), PNG_MAGIC);

  const snapped = await runTwo(root, {
    op: "snapshot",
    entry: "examples/demo/main.mjs",
    out: "dist/snap",
    micro: true,
    actions: [{ x: 100, y: 50 }],
  });
  assert.deepEqual(snapped.state, {
    width: 320,
    height: 180,
    taps: [{ x: 100, y: 50 }],
    restarts: 0,
  });
  assert.equal(snapped.files.png, "dist/snap/snapshot.png");
  const snapPng = await readFile(join(root, "dist/snap/snapshot.png"));
  assert.equal(snapPng.subarray(0, 8).toString("hex"), PNG_MAGIC);
  const disk = JSON.parse(await readFile(join(root, "dist/snap/report.json"), "utf8"));
  assert.deepEqual(disk, snapped);
});
