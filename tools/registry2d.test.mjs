import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createExtensions } from "../web/2d/extensions.mjs";
import { registry2d } from "./registry2d.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

const SETUP = `export function setup(host) {
  host?.log?.push(import.meta.url);
  return () => {};
}
`;

async function writePlugin(root, id, { requires = [], entry = "setup.mjs", body = SETUP, idField } = {}) {
  const dir = join(root, "extensions", id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({ id: idField ?? id, api: 1, requires, entry }, null, 2) + "\n",
  );
  await writeFile(join(dir, entry), body);
}

async function fixture(t, writers) {
  const root = await mkdtemp(join(tmpdir(), "registry2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "extensions"), { recursive: true });
  for (const write of writers) await write(root);
  return root;
}

test("enable closes requires, writes lock+module, install works", async (t) => {
  const root = await fixture(t, [
    (r) => writePlugin(r, "base"),
    (r) => writePlugin(r, "extra", { requires: ["base"] }),
    (r) => writePlugin(r, "unused"),
  ]);

  const discovered = await registry2d(root, { op: "discover" });
  assert.deepEqual(
    discovered.packages.map((p) => p.id),
    ["base", "extra", "unused"],
  );

  const enabled = await registry2d(root, { op: "enable", packages: ["extra"] });
  assert.deepEqual(enabled.enabled, ["base", "extra"]);

  const lock = JSON.parse(await readFile(join(root, ".mauri2d/registry.lock.json"), "utf8"));
  assert.equal(lock.version, 1);
  assert.deepEqual(lock.enabled, ["base", "extra"]);
  assert.equal(lock.packages.base.sha256, hash(SETUP));
  assert.equal(lock.packages.extra.requires[0], "base");

  const mod = await readFile(join(root, ".mauri2d/registry.mjs"), "utf8");
  assert.match(mod, /from "\.\.\/extensions\/base\/setup\.mjs"/);
  assert.match(mod, /export const plugins/);

  const { plugins } = await import(
    pathToFileURL(join(root, ".mauri2d/registry.mjs")).href + "?install"
  );
  const log = [];
  const ext = createExtensions(1);
  ext.install(plugins, { log });
  assert.deepEqual(ext.list(), ["base", "extra"]);
  assert.equal(log.length, 2);
  ext.dispose();

  const inspected = await registry2d(root, { op: "inspect" });
  assert.deepEqual(inspected.enabled, ["base", "extra"]);
});

test("disable removes dependents; conflict and cycle rejected", async (t) => {
  const root = await fixture(t, [
    (r) => writePlugin(r, "a"),
    (r) => writePlugin(r, "b", { requires: ["a"] }),
    (r) => writePlugin(r, "c", { requires: ["b"] }),
  ]);
  await registry2d(root, { op: "enable", packages: ["c"] });
  assert.deepEqual((await registry2d(root, { op: "inspect" })).enabled, ["a", "b", "c"]);

  const after = await registry2d(root, { op: "disable", packages: ["a"] });
  assert.deepEqual(after.enabled, []);

  await writePlugin(root, "bad", { idField: "other" });
  await assert.rejects(registry2d(root, { op: "discover" }), /Conflict: plugin id/);
  await rm(join(root, "extensions/bad"), { recursive: true, force: true });

  await writePlugin(root, "p", { requires: ["q"] });
  await writePlugin(root, "q", { requires: ["p"] });
  await assert.rejects(
    registry2d(root, { op: "enable", packages: ["p"] }),
    /Cycle in plugin dependencies/,
  );
});

test("tamper detection and symlink/traversal guards", async (t) => {
  const root = await fixture(t, [(r) => writePlugin(r, "core")]);
  await registry2d(root, { op: "enable", packages: ["core"] });

  await writeFile(join(root, "extensions/core/setup.mjs"), SETUP + "// mutated\n");
  await assert.rejects(registry2d(root, { op: "inspect" }), /Tampered: core/);

  await writeFile(join(root, "extensions/core/setup.mjs"), SETUP);
  await registry2d(root, { op: "inspect" });

  const evil = await mkdtemp(join(tmpdir(), "registry2d-evil-"));
  t.after(() => rm(evil, { recursive: true, force: true }));
  await writeFile(join(evil, "setup.mjs"), SETUP);
  await symlink(evil, join(root, "extensions/link"));
  await assert.rejects(registry2d(root, { op: "discover" }), /Symlinks are unsupported/);
  await rm(join(root, "extensions/link"), { force: true });

  await mkdir(join(root, "extensions/trav"), { recursive: true });
  await writeFile(
    join(root, "extensions/trav/plugin.json"),
    JSON.stringify({ id: "trav", api: 1, requires: [], entry: "../core/setup.mjs" }) + "\n",
  );
  await assert.rejects(registry2d(root, { op: "discover" }), /must not contain \.\./);
});
