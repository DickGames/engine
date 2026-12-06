import assert from "node:assert/strict";
import test from "node:test";
import {decodeHDR} from "./radiance-hdr.mjs";
import {studioHDR} from "./hdr-fixture.mjs";
const header=spec=>Buffer.from("#?RGBE\r\nFORMAT=32-bit_rle_rgbe\r\n\r\n"+spec+"\r\n");
test("RLE literal and repeat, linear HDR, exposure and yaw",()=>{
 const decode=decodeHDR(studioHDR()),sky=decode();
 assert.deepEqual(sky([0,0,1]),[15,14,12]);
 assert.deepEqual(decode({yawDegrees:90,exposureEV:-1})([1,0,0]),[7.5,7,6]);
 assert.notDeepEqual(sky([1,0,0]),sky([0,0,1]));
});
test("flat RGBE, both scanline flips, poles and linear interpolation across longitude seam",()=>{
 const row=[[128,0,0,129],[0,0,0,0],[0,0,0,0],[0,0,128,131]];
 const black=row.map(()=>[255,255,255,0]);
 const sky=decodeHDR(Buffer.concat([header("+Y 2 -X 4"),Buffer.from([...black,...row.reverse()].flat())]))();
 assert.deepEqual(sky([0,1,-0.001]),[.5,0,2]);
 assert.deepEqual(sky([0,-1,0]),[0,0,0]);
 assert.deepEqual(sky([0,0,-1]),[.25,0,1]);
 assert.deepEqual(sky([-0,0,-1]),sky([0,0,-1]));
});
test("reject truncated, oversized, unsupported and malformed runs",()=>{
 const rle=data=>Buffer.concat([header("-Y 4 +X 8"),Buffer.from(data)]);
 for(const bytes of [studioHDR().subarray(0,-1),header("-Y 8192 +X 16384"),header("-Y 2 +X 2"),
  rle([2,2,0,9]),rle([2,2,0,8,0]),rle([2,2,0,8,137,1]),Buffer.from("EXR")])
  assert.throws(()=>decodeHDR(bytes));
});
