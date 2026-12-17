import { spawn } from "node:child_process";
import { nativeBinary } from "./fixtures/mauri.mjs";

const READINESS_MS = 30_000;
export const LOCK_CONTENTION_MESSAGE = "File transaction in progress";

function missingBinaryDiagnostic(cause) {
  const hint =
    "Build the mauri CLI (cargo build --manifest-path tools/mauri/Cargo.toml), set MAURI_BIN, or install mauri on PATH.";
  if (cause?.code === "ENOENT") {
    return "mauri CLI not found (no local tools/mauri/target build and not on PATH). " + hint;
  }
  const msg = cause?.message ? String(cause.message) : "";
  return msg ? msg + " " + hint : hint;
}

const LOCK_READY = "locked\n";

/**
 * @param {string} root
 * @returns {Promise<{ child: import("node:child_process").ChildProcessWithoutNullStreams, exitPromise: Promise<void> }>}
 */
export async function acquireLock(root) {
  const bin = nativeBinary();
  const child = spawn(bin, ["lock", root], {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const exitPromise = new Promise((resolve, reject) => {
    child.once("error", (err) => {
      reject(Error(missingBinaryDiagnostic(err)));
    });
    child.once("exit", (code, signal) => {
      if (code === 0 || signal === "SIGTERM" || signal === "SIGKILL") {
        resolve();
        return;
      }
      reject(
        Error(
          "mauri lock exited with code " +
            code +
            (signal ? " signal " + signal : "") +
            (stderr.trim() ? ": " + stderr.trim() : ""),
        ),
      );
    });
  });

  try {
    await waitLockReady(child, () => stdout, () => stderr, exitPromise);
  } catch (err) {
    try {
      if (!child.stdin.destroyed) child.stdin.end();
    } catch {
      /* ignore */
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
    await exitPromise.catch(() => {});
    throw err;
  }

  return { child, exitPromise };
}

/**
 * @param {import("node:child_process").ChildProcessWithoutNullStreams} child
 * @param {() => string} getStdout
 * @param {() => string} getStderr
 * @param {Promise<void>} exitPromise
 */
function waitLockReady(child, getStdout, getStderr, exitPromise) {
  if (getStdout().includes(LOCK_READY)) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off("data", onStdout);
      child.off("exit", onEarlyExit);
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      finish(Error("timed out waiting for mauri lock"));
    }, READINESS_MS);

    const onStdout = () => {
      if (getStdout().includes(LOCK_READY)) {
        child.off("exit", onEarlyExit);
        finish();
      }
    };

    const onEarlyExit = (code, signal) => {
      if (getStdout().includes(LOCK_READY)) return;
      const errText = getStderr();
      if (errText.includes(LOCK_CONTENTION_MESSAGE)) {
        finish(Error(LOCK_CONTENTION_MESSAGE));
        return;
      }
      finish(
        Error(
          "mauri lock exited before ready (code=" +
            code +
            (signal ? " signal=" + signal : "") +
            "): " +
            (errText.trim() || getStdout().trim() || missingBinaryDiagnostic()),
        ),
      );
    };

    child.stdout.on("data", onStdout);
    child.on("exit", onEarlyExit);
    onStdout();
  });
}

/**
 * @param {{ child?: import("node:child_process").ChildProcess, exitPromise?: Promise<void> } | null | undefined} handle
 */
export async function releaseLock(handle) {
  if (!handle?.child) return;
  const { child, exitPromise } = handle;
  if (!child.stdin.destroyed) {
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
  }
  if (exitPromise) await exitPromise;
}