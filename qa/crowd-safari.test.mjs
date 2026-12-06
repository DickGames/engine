import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
test("locked driver, interrupted tier, resume and changed kit", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ios-driver-")),
    out = join(root, "reports");
  const identity = {
    inputs: { "pkg/game_viewer_bg.wasm": "first" },
    browser: "test",
    devicePixelRatio: 2,
  };
  let locked = true,
    stop = true,
    current,
    started = 0,
    closed = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    const data = body ? JSON.parse(body) : {};
    let value = null;
    if (req.method === "DELETE") closed++;
    else if (req.url === "/session") {
      if (locked) {
        locked = false;
        res.statusCode = 500;
        value = { message: "device is locked" };
      } else value = { sessionId: "fake" };
    } else if (req.url.endsWith("/async")) value = identity;
    else if (data.args?.length) {
      current = data.args[0];
      started++;
    } else if (data.script?.includes("JSON.stringify")) {
      const { backend, policy, tier, model } = current;
      value = JSON.stringify({
        ...identity,
        backend,
        policy,
        split: model === "split",
        smoothing: false,
        error: stop && started === 2 ? "interrupted" : null,
        raw: [
          {
            ...identity,
            count: tier,
            backend: "Gl",
            hidden: false,
            interval: { p95: 16 },
            visibility: { visible: tier },
          },
        ],
      });
    } else value = true;
    res.end(JSON.stringify({ value }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const run = (...flags) =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL("./crowd-safari.mjs", import.meta.url)),
        "http://localhost/",
        out,
        String(server.address().port),
        "webgl2",
        ...flags,
      ],
      { env: { ...process.env, IOS_UNLOCK_WAIT_SECONDS: "10" } },
    );
  await assert.rejects(run(), /interrupted/);
  assert.equal((await readdir(out)).length, 1);
  stop = false;
  await run("--resume");
  assert.equal(started, 31);
  assert.equal((await readdir(out)).length, 30);
  identity.inputs["pkg/game_viewer_bg.wasm"] = "changed";
  await assert.rejects(run("--resume"), /different|equal/);
  assert.equal(started, 31);
  assert.equal(closed, 3);
});
