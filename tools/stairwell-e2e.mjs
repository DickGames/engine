// Build a standalone SDK game and walk its residential stair flight in two renderers.
import assert from "node:assert/strict";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { newProject, buildProject, serve } from "./project.mjs";

const buildDemo = process.argv[2] === "--demo";
const city=process.argv[2]==="--city-project";
const streamed=city||process.argv[2]==="--stream-project";
const keepDistricts = streamed || process.argv[2] === "--district-project";
const keepFlight = process.argv[2] === "--flight" || keepDistricts;
if ((buildDemo || keepFlight) && !process.argv[3]) throw Error("Pass an empty project directory after --demo or --flight");
const root = buildDemo || keepFlight ? resolve(process.argv[3]) : await mkdtemp(join(tmpdir(), "sdk-stairwell-"));
const count = 18, height = 3, run = 6.4, depth = run / count;
const box = (id, position, scale, extra = {}) => ({
  id, position, scale, body: {kind:"fixed", collision_layers:1, ...extra},
});
const actor = (id, position) => ({
  id, position, scale:[0.36,1.4,0.36], color:[.2,.6,.9,1],
  body: {kind:"kinematic", collision_layers:2, collision_mask:5,
    character:{step_height:.22, step_width:.09, max_slope_degrees:40, snap_distance:.24, move_with_platform:true}},
});
const levels = [{
  version:1, camera:{eye:[6,6,10],target:[3,1.5,0]},
  navigation:{origin:[-3.5*depth,0,-2*depth],cell_size:depth,
    rows:Array.from({length:7}, () => Array.from({length:29}, (_,i) => Math.min(count, Math.max(0,i-3)) * height/count))},
  entities:[
    box("floor",[3,-.15,0],[18,.3,4]),
    ...Array.from({length:count}, (_,i) => {
      const top = (i+1)*height/count;
      return box("tread-"+i, [(i+.5)*depth,top/2,0], [depth,top,4]);
    }),
    box("landing",[8.4,1.5,0],[4,3,4]),
    box("finish-wall",[9.6,4.25,0],[.25,2.5,4]),
    box("marker",[-.37,.75,-.5],[.12,1.5,.6],{sensor:true,collision_layers:4}),
    box("decoration",[2,2,-.5],[.15,4,.6],{collision_layers:8}),
    actor("player",[-1,.708,-.5]),actor("guide",[-1,.708,depth]),
  ],
},{
  version:1,camera:{eye:[5,4,7],target:[0,1,0]},
  entities:[box("lift",[0,-.15,0],[2,.3,2],{kind:"kinematic"}),
    actor("player",[0,.708,0])],
},{
  version:1, camera:{eye:[5,4,7],target:[1,1,0]},
  entities:[
    box("floor",[2,-.15,0],[22,.3,5]),
    box("north-wall",[0,1.5,1],[2,3,.2]),
    box("south-wall",[0,1.5,-1],[2,3,.2]),
    {id:"delivery-line",position:[4,.006,0],scale:[.08,.01,3],color:[.92,.65,.18,1]},
    box("hurdle",[0,.275,0],[.25,.55,3]),
    box("crate",[2.5,.35,0],[.7,.7,.7],{kind:"dynamic",lock_rotation:true,friction:.2}),
    actor("player",[-1.25,.708,0]),
  ],
}];

// Tiny distinct authored cues let the test identify which decoded sample really played.
function cueWav(samples, frequency) {
  const rate = 24000, bytes = samples * 2, wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF"); wav.writeUInt32LE(36 + bytes, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(bytes, 40);
  for (let i = 0; i < samples; i++) {
    const envelope = Math.sin(Math.PI * i / samples) ** 2;
    wav.writeInt16LE(Math.round(3000 * envelope * Math.sin(i * 2 * Math.PI * frequency / rate)), 44 + i * 2);
  }
  return wav;
}
const states = Object.fromEntries(["Idle","Walk","Takeoff","Fall","Land"].map(clip =>
  [clip.toLowerCase(), {clip, looping:["Idle","Walk"].includes(clip)}]));
levels[2].entities.find(e => e.id === "player").visible = false;
levels[2].entities.push({
  id:"surveyor", position:[-1.25,.008,0], shape:"mesh",
  asset:"../assets/surveyor.glb", animator:{initial:"idle",fade:.09,states},
});

let server, browser;
async function buildAndCheck() {
  await newProject(root);
  const manifest = join(root,"Cargo.toml");
  await writeFile(manifest,(await readFile(manifest,"utf8")).replace("default-features = false","default-features = true").replace("[dependencies]", '[dependencies]\nserde = { version = "1", features = ["derive"] }\nserde_json = "1"'));
  await mkdir(join(root,"assets"),{recursive:true});
  await copyFile(new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url), join(root,"assets/surveyor.glb"));
  for (const [id,samples,hz] of [["footstep",1200,110],["takeoff",1920,330],["landing",2400,76]]) {
    await writeFile(join(root,"assets",id+".wav"),cueWav(samples,hz));
  }
  await mkdir(join(root,"scenes"),{recursive:true});
  await writeFile(join(root,"scene.json"), JSON.stringify(levels[0]));
  await writeFile(join(root,"scenes/lift.json"), JSON.stringify(levels[1]));
  await writeFile(join(root,"scenes/jump.json"), JSON.stringify(levels[2]));
  await copyFile(new URL("../qa/stairwell/logic.rs", import.meta.url),join(root,"src/logic.rs"));
  await copyFile(new URL("../qa/stairwell/ui.json", import.meta.url),join(root,"ui.json"));
  if (buildDemo) {
    const course = structuredClone(levels[2]);
    course.entities.find(e => e.id === "surveyor").asset = "assets/surveyor.glb";
    course.hud = {title:"Stairwell", objective:"Jump the hurdle and push the crate across the gold line."};
    await writeFile(join(root,"scene.json"), JSON.stringify(course));
  }
  const districts=keepDistricts || process.argv[2]==="--district-test";
  if(districts)await writeFile(join(root,"districts.json"),JSON.stringify({
    version:1,id:"stairs",revision:1,start:"flight",districts:[
      {id:"flight",scene:"scene.json",bounds:[-20,-20,20,20],entry:[0,0,0]},
      {id:"jump",scene:"scenes/jump.json",bounds:[-20,-20,20,20],entry:[0,0,0]}
    ]
  }));
  const support=streamed || process.argv[2]==="--support-test";
  if(support){
    const districts=[];
    await writeFile(join(root,"scene.json"),JSON.stringify({
      version:1,entities:[actor("player",[1,.708,0])]
    }));
    if(city){
      const {makeFacade}=await import("./city-fixture.mjs");
      for(let i=0;i<64;i++)await makeFacade(root,i,true);
      for(let i=0;i<8;i++)await makeFacade(root,i,false);
    }
    for(let i=0;i<64;i++){
      const scene="scenes/block-"+i+".json",x=2*i+1;
      await writeFile(join(root,scene),JSON.stringify({version:1,entities:[
        box("floor",[x,-.15,0],[2,.3,4]),
        ...(city?[{id:"shop",shape:"mesh",asset:"../assets/shop"+i+".glb",position:[x,0,-2.7],
          lod:{asset:"../assets/far"+(i%8)+".glb",distance:12}}]:[]),
        ...(streamed?[{id:"landmark",shape:"mesh",asset:"../assets/surveyor.glb",position:[x,0,-1]}]:[])
      ]}));
      districts.push({id:"b"+i,scene,bounds:[x-1,-2,x+1,2],entry:[x,0,0]});
    }
    await writeFile(join(root,"districts.json"),JSON.stringify({version:1,id:"blocks",revision:1,start:"b0",districts}));
  }
  await buildProject(root);
  if(city)for(const file of ["city-motion.html","city-motion.mjs"])
    await copyFile(new URL("../qa/"+file,import.meta.url),join(root,"dist",file));
  if(support&&!streamed)return (await import("./support-e2e.mjs")).checkSupport(root);
  if(districts && !keepDistricts)return (await import("./district-transition-e2e.mjs")).checkTransitions(root);
  if (buildDemo || keepFlight) return;
  server = await serve(join(root,"dist"));
  browser = await chromium.launch({channel:"chrome", executablePath:process.env.CHROME_PATH,
    args:["--enable-unsafe-webgpu","--enable-unsafe-swiftshader"]});
  const results = [];
  for (const [query,backend] of [["webgpu","BrowserWebGpu"],["webgl2","Gl"]]) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror",e => errors.push(e.message));
    await page.addInitScript(() => {
      window.played = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function(...args) {
        window.played.push(Math.round(this.buffer.duration * 1000));
        return start.apply(this,args);
      };
    });
    await page.goto(server.url + "/?paused&renderer=" + query);
    await page.waitForFunction(() => window.engine || window.engineError);
    await page.keyboard.press("Shift");
    const result = await page.evaluate(async () => {
      const g = window.engine;
      function walk(frames,x) {
        let f;
        for(let i=0;i<frames;i++) f = g.step(1/60,{x});
        return f;
      }
      const pos = (f,id) => f.entities.find(e=>e.id===id).position;
      const up = walk(255,1);
      const atWall = pos(up,"player"), guide = pos(up,"guide");
      let down, worstClearance = 0, firstGap;
      for (let i=0;i<240;i++) {
        down = walk(1,-1);
        const [x,y] = pos(down,"player");
        // The trailing edge of the player's box may still rest on a higher tread.
        const tread = Math.min(18, Math.max(0, Math.ceil((x+.18+.018)/(6.4/18))));
        const clearance = y-.7 - tread/6;
        worstClearance = Math.max(worstClearance, clearance);
        if (clearance>.06 && !firstGap) firstGap = {x,y,i,tread};
      }
      const back = pos(down,"player"), guideBack = pos(down,"guide");
      await g.changeScene("scenes/lift.json");
      const lift = walk(205,0);
      await g.changeScene("jump.json");
      const start = pos(walk(15,0),"player");
      const phases = new Set(), cues = [];
      const observe = frame => {
        phases.add(frame.entities.find(e => e.id === "surveyor").animation_state);
        for (const e of frame.game_events) if (e.kind === "play_sound") cues.push(e.name);
      };
      observe(g.state());
      let apex = start[1], crossingY, jumpFrame, cameraInPassage;
      for (let tick = 0; tick < 65; tick++) {
        jumpFrame = g.step(1/60, {x:1, interact:true});
        observe(jumpFrame);
        if (tick === 2 || tick === 62) await new Promise(r=>setTimeout(r,100));
        const [x,y] = pos(jumpFrame,"player");
        apex = Math.max(y,apex);
        if (crossingY === undefined && x >= 0) {
          crossingY = y;
          cameraInPassage = jumpFrame.camera.eye[2] - jumpFrame.camera.target[2];
        }
      }
      const landed = pos(jumpFrame,"player");
      let pushed;
      for (let i=0; i<65; i++) { pushed = walk(1,1); observe(pushed); }
      await new Promise(r=>setTimeout(r,150));
      const jump = {phases:[...phases], cues, played:[...new Set(window.played)], start,apex,crossingY,cameraInPassage,cameraAfterPassage:pushed.camera.eye[2]-pushed.camera.target[2],landed,crate:pos(pushed,"crate"),player:pos(pushed,"player")};
      return {jump,backend:g.backend(),atWall,guide,status:up.hud.message,guideBack,returnStatus:down.hud.message,worstClearance,firstGap,checkpoints:up.hud.score,back,
        rider:pos(lift,"player"),platform:pos(lift,"lift")};
    });
    assert.deepEqual(errors,[]);
    assert.equal(result.backend,backend);
    assert(result.atWall[0]>9 && result.atWall[0]<9.48 && Math.abs(result.atWall[1]-3.7)<.04);
    assert.equal(result.status,"Arrived");
    assert(Math.abs(result.guide[0]-7.3)<.05 && Math.abs(result.guide[1]-3.7)<.04);
    assert(result.back[0]<0 && Math.abs(result.back[1]-.7)<.04);
    assert(result.worstClearance<.06, "Feet lost the descending flight");
    assert.equal(result.returnStatus,"Arrived");
    assert(Math.abs(result.guideBack[0]+1)<.05 && Math.abs(result.guideBack[1]-.7)<.04);
    assert.equal(result.checkpoints,1);
    assert(Math.abs(result.rider[1] - (result.platform[1]+.85))<.04);
    const {jump} = result;
    assert(Math.abs(jump.cameraInPassage - .74) < .01, "Camera probe must stop before the passage wall");
    assert(Math.abs(jump.cameraAfterPassage - 3) < .001, "Camera must extend past the end of the wall");
    assert(jump.apex > jump.start[1] + .75 && jump.crossingY > .55 + .7);
    assert(jump.landed[0] > .5 && Math.abs(jump.landed[1] - jump.start[1]) < .035);
    assert(jump.crate[0] > 3 && jump.player[0] < jump.crate[0] - .45);
    assert.deepEqual(jump.phases,["idle","takeoff","fall","land","walk"]);
    assert.equal(jump.cues.filter(n=>n==="assets/landing.wav").length,1);
    assert.equal(jump.cues.filter(n=>n==="assets/takeoff.wav").length,1);
    assert(jump.cues.includes("assets/footstep.wav"));
    assert.deepEqual(jump.played.sort((a,b)=>a-b),[50,80,100]);
    const checkpointSlot = "after-push";
    await page.evaluate(slot => window.engine.save(slot), checkpointSlot);
    const traceContinuation = () => {
      const game = window.engine;
      const sample = frame => ({
        tick: frame.tick,
        score: frame.hud.score,
        player: frame.entities.find(e => e.id === "player").position,
        crate: frame.entities.find(e => e.id === "crate").position,
      });
      const samples = [sample(game.state())];
      for (let i = 1; i <= 18; i++) {
        const frame = game.step(1/60, {});
        if ([1, 6, 18].includes(i)) samples.push(sample(frame));
      }
      return samples;
    };
    const uninterrupted = await page.evaluate(traceContinuation);
    assert.equal(uninterrupted[0].score, 1);
    assert(uninterrupted.at(-1).crate[0] > uninterrupted[0].crate[0] + .03,
      "Released crate should retain measurable forward momentum");
    await page.reload();
    await page.waitForFunction(() => window.engine || window.engineError);
    assert.equal(await page.evaluate(() => window.engine.state().entities.some(e => e.id === "crate")), false);
    await page.evaluate(slot => window.engine.load(slot), checkpointSlot);
    const resumed = await page.evaluate(traceContinuation);
    let maxPositionError = 0;
    for (const [i, expected] of uninterrupted.entries()) {
      assert.equal(resumed[i].tick, expected.tick);
      assert.equal(resumed[i].score, 1, "Restored delivery must award its point only once");
      for (const id of ["player", "crate"]) {
        const error = Math.hypot(...resumed[i][id].map((value, axis) => value - expected[id][axis]));
        maxPositionError = Math.max(maxPositionError, error);
        assert(error <= (i === 0 ? .00001 : .001), `${id} diverged by ${error} at tick ${expected.tick}`);
      }
    }
    const rollback = await page.evaluate(async slot => {
      const game = window.engine;
      const goodKey = Object.keys(localStorage).find(k => k.endsWith(":" + slot));
      const saved = localStorage.getItem(goodKey);
      game.save("corrupt");
      const key = Object.keys(localStorage).find(k => k.endsWith(":corrupt"));
      const doc = JSON.parse(localStorage.getItem(key));
      doc.state = null;
      localStorage.setItem(key, JSON.stringify(doc));
      const before = game.state();
      let rejected = false;
      try { await game.load("corrupt"); } catch { rejected = true; }
      game.deleteSave("corrupt");
      return {rejected, intact:JSON.stringify(game.state()) === JSON.stringify(before), retained:saved !== null && localStorage.getItem(goodKey) === saved};
    }, checkpointSlot);
    assert.deepEqual(rollback, {rejected:true, intact:true, retained:true});
    result.saveLoad = {slot:checkpointSlot, uninterrupted, resumed, maxPositionError, rollback};
    // Use the actual keyboard loop on this same level after the fixed-step route.
    await page.evaluate(() => {
      window.engine.setBinding("interact","keyboard",["KeyF"]);
      window.engine.resume();
    });
    await page.keyboard.press("f");
    await page.waitForFunction(() => window.engine.state().entities.find(e=>e.id==="player").position[1] > .95);
    result.remappedJump = "KeyF";
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify(result));
    results.push(result);
    await page.close();
  }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify({browser:browser.version(), steps:count, rise:height, run, results}, null, 2) + "\n");
}
try {
  await buildAndCheck();
} finally {
  await browser?.close();
  await server?.stop();
  if (!buildDemo && !keepFlight) await rm(root,{recursive:true,force:true});
}
