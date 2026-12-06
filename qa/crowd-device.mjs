// Assemble only the public viewer, runner and Surveyor. Serve this directory at /.
import {copyFile,mkdir} from "node:fs/promises";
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
