import {readFile} from "node:fs/promises";
import assert from "node:assert/strict";
import {preview} from "./preview.mjs";
const body=await readFile(new URL("../qa/city-motion.mjs",import.meta.url),"utf8");
for(const renderer of ["webgl2","auto"]){
  const session=await preview(process.argv[2],{renderer,width:480,height:270});
  try{
    await session.page.route("**/city-motion.mjs",route=>route.fulfill({contentType:"text/javascript",body}));
    const result=await session.page.evaluate(async options=>(await import("/city-motion.mjs")).runCity(options),
      {gl:renderer==="webgl2",ahead:Number(process.argv[3]??1),last:Number(process.argv[4]??15)});
    assert.deepEqual(session.errors,[]);
    console.log(JSON.stringify(result));
  }finally{await session.stop()}
}
