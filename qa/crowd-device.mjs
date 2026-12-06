// Assemble only the public viewer, runner and Surveyor. Serve this directory at /.
import {splitSurveyor} from "./split-surveyor.mjs";
import {copyFile,mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
const [dist,out]=process.argv.slice(2);
if(!dist||!out)throw Error("Pass viewer dist and a new output directory");
await mkdir(out);
for(const dir of ["pkg","assets"])await mkdir(join(out,dir));
for(const name of ["game_viewer.js","game_viewer_bg.wasm"])
 await copyFile(join(dist,name),join(out,"pkg",name));
for(const [src,dst] of [["crowd-device.html","index.html"],["crowd-runner.mjs","crowd-runner.mjs"],
 ["../examples/switchpost/assets/surveyor.glb","assets/surveyor.glb"]])
 await copyFile(new URL(src,import.meta.url),join(out,dst));

await copyFile(new URL("../web/appearance-pool.mjs",import.meta.url),join(out,"appearance-pool.mjs"));
const parts=splitSurveyor(await readFile(join(out,"assets/surveyor.glb")));
for(const [i,name] of ["lower","upper"].entries())
 await writeFile(join(out,name+".glb"),parts[i]);

const {createHash}=await import("node:crypto");
const inputs={};
for(const file of ["index.html","crowd-runner.mjs","appearance-pool.mjs","pkg/game_viewer.js","pkg/game_viewer_bg.wasm","assets/surveyor.glb","lower.glb","upper.glb"])
 inputs[file]=createHash("sha256").update(await readFile(join(out,file))).digest("hex");
await writeFile(join(out,"inputs.json"),JSON.stringify(inputs,null,2)+"\n");
