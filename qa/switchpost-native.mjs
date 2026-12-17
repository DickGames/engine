// Launch the game through the Rust mauri binary and confine input and capture to its native window.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { nativeBinary } from "../tools/fixtures/mauri.mjs";

if (process.platform !== "darwin") throw Error("This test requires macOS WindowServer");
const root = fileURLToPath(new URL("../", import.meta.url));
const bin = nativeBinary();
const project = join(root, "examples/switchpost");
const scratch = await mkdtemp(join(tmpdir(), "switchpost-native-"));
const helper = join(scratch, "event");
let game, player, closed, log = "";
try {
  execFileSync("xcrun", ["clang", "-fobjc-arc", "-framework", "Cocoa", "-framework", "CoreGraphics",
    join(root,"qa/native-input.m"), "-o", helper]);
  const settings = join(scratch, Buffer.from("observatory-watch").toString("hex"), "settings");
  await mkdir(settings, {recursive:true});
  await writeFile(join(settings, "slot-keyboard-v1.json"), JSON.stringify({
    left:["ArrowLeft","KeyA"], right:["KeyF"], up:["ArrowUp","KeyW"], down:["ArrowDown","KeyS"],
    interact:["Space","KeyE"], restart:["KeyR"],
  }));
  game = spawn(bin, ["native", project], {
    cwd: root, env: { ...process.env, ENGINE_SAVE_DIR: scratch }, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const pipe of [game.stdout, game.stderr]) pipe.on("data", x => { log = (log+x).slice(-8192); });
  closed = new Promise((resolve,reject)=>{ game.once("close",resolve); game.once("error",reject); });
  async function until(check, ms, message) {
    const deadline = Date.now()+ms;
    do {
      if (game.exitCode !== null) throw Error(log);
      const value = check();
      if (value) return value;
      await delay(100);
    } while (Date.now()<deadline);
    throw Error(message+"\n"+log);
  }
  const event = (...args) => execFileSync(helper, [String(player), ...args.map(String)], { encoding: "utf8" }).trim();
  await until(() => {
    const rows = execFileSync("ps", ["-axo","pid=,command="], {encoding:"utf8"});
    const line = rows.split("\n").map(r=>r.trim()).find(r=>
      r.includes("/sdk-native-player ") && r.includes(project));
    player = line?.split(/\s+/, 1)[0];
    return player && event().includes("Двор обсерватории");
  }, 300_000, "Native window did not open");
  const titles = [];
  const waitScore = async (status, score) => {
    const title = await until(()=>{const text=event();return text.includes(status) && text.endsWith("·  "+score) && text;},
      45_000, "Expected "+status+" score "+score);
    titles.push(title);
  };
  await waitScore("playing",0);
  await delay(400);
  const key = async code => { event(code,150); await delay(230); };
  // Saved F/A dispatch east/west, E toggles the gate, S selects Lev.
  await key(3);
  await key(14);
  const windowId = event("info");
  assert.match(windowId,/^\d+$/);
  const capture = "switchpost-native.png";
  execFileSync("screencapture",["-x","-o","-l",windowId,join(scratch,"full.png")]);
  execFileSync("sips",["-Z","960",join(scratch,"full.png"),"--out",join(root,"qa/results",capture)],{stdio:"ignore"});
  await waitScore("playing",1);
  await key(0);
  await waitScore("playing",2);
  await key(1);
  await key(0);
  await waitScore("playing",3);
  await key(3);
  await waitScore("won",4);
  const result = {platform:"macOS Metal", method:"Launched the Switchpost project with mauri native. Loaded an isolated saved mapping (east → F). Sent F/A/S/E keyboard events to its window, closed the central gate during Ada's first delivery, and observed the native title after every arrival.", titles, capture};
  await writeFile(join(root,"qa/results/switchpost-native.json"),JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify(result));
} finally {
  if(player && game?.exitCode===null) { try { process.kill(Number(player)); } catch {} }
  else if(game?.exitCode===null) game.kill();
  if(closed) await closed;
  await rm(scratch,{recursive:true,force:true});
}
