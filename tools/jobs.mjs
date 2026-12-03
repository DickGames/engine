import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { projectPath } from "./files.mjs";
const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));
const limit = 64 * 1024;
export function jobManager(root) {
  const jobs = new Map();
  function find(id) {
    const job = jobs.get(id);
    if (!job) throw Error("Unknown job");
    return job;
  }
  function status(id, cursor = 0) {
    const j = find(id);
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw Error("Invalid log cursor");
    const start = Math.max(j.offset, Math.min(cursor, j.offset + j.log.length));
    const log = j.log.slice(start - j.offset, start - j.offset + 8192);
    return {
      job: id,
      state: j.state,
      code: j.code,
      start,
      cursor: start + log.length,
      log,
      more: start + log.length < j.offset + j.log.length,
    };
  }
  function cancel(id) {
    const j = find(id);
    if (j.state === "running") {
      j.state = "cancelling";
      try {
        if (process.platform === "win32") j.child.kill();
        else process.kill(-j.child.pid, "SIGTERM");
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
    }
    return status(id);
  }
  return {
    async start({ operation, path, name }) {
      if (!["build", "import", "test"].includes(operation))
        throw Error("Expected build, import or test");
      if (
        [...jobs.values()].some((j) =>
          ["running", "cancelling"].includes(j.state),
        )
      )
        throw Error("Another job is active");
      const args = [cli, operation, root];
      if (operation === "import") {
        args.push(await projectPath(root, path));
        if (name) args.push(name);
      }
      while (jobs.size >= 16) jobs.delete(jobs.keys().next().value);
      const id = randomUUID(),
        child = spawn(process.execPath, args, {
          cwd: root,
          env: { ...process.env, ENGINE_MCP_JOB: "1" },
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
        });
      const j = { child, state: "running", code: null, log: "", offset: 0 };
      jobs.set(id, j);
      function append(value) {
        j.log += value;
        if (j.log.length > limit) {
          const n = j.log.length - limit;
          j.log = j.log.slice(n);
          j.offset += n;
        }
      }
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8");
        stream.on("data", append);
      }
      child.on("error", (e) => append(e.message));
      j.done = new Promise((resolve) =>
        child.once("close", (code) => {
          j.code = code;
          j.state =
            j.state === "cancelling"
              ? "cancelled"
              : code === 0
                ? "succeeded"
                : "failed";
          resolve();
        }),
      );
      return { job: id, state: "running" };
    },
    status,
    cancel,
    async close() {
      for (const id of jobs.keys()) cancel(id);
      await Promise.all([...jobs.values()].map((j) => j.done));
    },
  };
}
