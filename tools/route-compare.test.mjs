import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareRoutes } from "./route-compare.mjs";

test("comparison keeps unmatched ticks separate, escapes text and confines captures", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "compare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function report(name, tick, image) {
    const dir = "captures/route-" + name + "/";
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(
      join(root, dir, "0.png"),
      Buffer.from("89504e470d0a1a0a", "hex"),
    );
    await writeFile(
      join(root, dir, "steps.json"),
      JSON.stringify([{ ticks: tick }]),
    );
    await writeFile(
      join(root, dir, "report.json"),
      JSON.stringify({
        passed: true,
        replay: dir + "steps.json",
        frames: [{ index: 0, tick, path: image ?? dir + "0.png" }],
      }),
    );
    return dir + "report.json";
  }
  const before = await report("first", 10),
    after = await report("second", 20);
  const result = await compareRoutes(root, {
    before,
    after,
    changes: [{ id: "</pre><script>" }],
  });
  assert.equal(result.sameSteps, false);
  assert.equal(result.paired, 0);
  assert.equal(result.unpaired, 2);
  const html = await readFile(join(root, result.path), "utf8");
  assert.match(html, /Replay steps differ/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  const bad = await report("bad", 10, "captures/route-first/0.png");
  await assert.rejects(
    compareRoutes(root, { before, after: bad }),
    /Invalid route frame/,
  );
  await assert.rejects(
    compareRoutes(root, { before, after: "../report.json" }),
    /Expected a game_route/,
  );
});
