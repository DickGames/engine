import {
  lstat,
  realpath,
  stat,
  mkdir,
  writeFile,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve, relative, sep, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

let stopping = false;
if (process.env.ENGINE_MCP_JOB === "1") {
  process.on("SIGTERM", () => {
    stopping = true;
    process.exitCode = 130;
  });
}
export const exists = (path) =>
  stat(path).then(
    () => true,
    (e) => {
      if (e.code === "ENOENT") return false;
      throw e;
    },
  );

export function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

// Source writes and HTTP reads must never follow a project symlink to an external file.
export async function projectPath(root, name) {
  if (
    typeof name !== "string" ||
    !name ||
    isAbsolute(name) ||
    name.includes("\0")
  )
    throw Error("Expected a project-relative path");
  root = await realpath(root);
  const path = resolve(root, name);
  if (!inside(root, path) || path === root)
    throw Error("Path is outside project");
  let part = root;
  for (const segment of relative(root, path).split(sep)) {
    part = join(part, segment);
    try {
      if ((await lstat(part)).isSymbolicLink())
        throw Error("Symlinks are unsupported: " + segment);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return path;
}

export async function atomicWrite(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const staging = join(dirname(path), ".tmp-" + randomUUID());
  try {
    await writeFile(staging, data, { flag: "wx" });
    await rename(staging, path);
  } finally {
    await rm(staging, { force: true });
  }
}

export function run(
  program,
  args,
  { cwd, env = process.env, quiet = false } = {},
) {
  if (stopping) return Promise.reject(Error("Job cancelled"));
  return new Promise((accept, reject) => {
    const p = spawn(program, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    p.stdout.on("data", (d) => {
      out = (out + d).slice(-512000);
      if (!quiet) process.stderr.write(d);
    });
    p.stderr.on("data", (d) => {
      err = (err + d).slice(-512000);
      if (!quiet) process.stderr.write(d);
    });
    p.once("error", reject);
    p.once("close", (code) =>
      code === 0
        ? accept(out)
        : reject(
            Error(
              program + " exited " + code + "\n" + (err || out).slice(-5000),
            ),
          ),
    );
  });
}
