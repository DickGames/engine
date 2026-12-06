// Public synthetic geometry shared by browser export and comparison adapters.
import {writeFile,mkdir,copyFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {newProject} from "../../../tools/project.mjs";

const root=resolve(process.argv[2]??"daylight-game");
await newProject(root);
await copyFile(new URL("./logic.rs",import.meta.url),join(root,"src/logic.rs"));
for (const dir of ["prefabs","scenes"]) await mkdir(join(root,dir),{recursive:true});
const entities=[];
function box(id,position,scale,color,shape="box"){
  entities.push({id,position,scale,color:[...color,1],shape});
}
const plaster=[0.79,0.69,0.53],wood=[0.31,0.11,0.045],teal=[0.032,0.22,0.21];
box("street",[0,-0.1,2],[18,0.2,16],[0.32,0.33,0.31]);
box("floor",[0,0.02,-2],[6,0.04,5],wood);
box("ceiling",[0,3.2,-2],[6.4,0.2,5.4],plaster);
box("back",[0,1.55,-4.5],[6,3.1,0.2],teal);
box("west",[-3,1.55,-2],[0.2,3.1,5],plaster);
box("sill",[3,0.45,-2],[0.2,0.9,5],plaster);
box("lintel",[3,2.85,-2],[0.2,0.5,5],plaster);
for(const z of [-4,-2,0]) box("mullion"+z,[3,1.7,z],[0.2,1.8,0.12],wood);
for(const x of [-1.95,1.95]) box("front"+x,[x,1.55,0.5],[2.1,3.1,0.2],plaster);
box("door-header",[0,2.8,0.5],[1.8,0.6,0.2],plaster);
box("canopy",[0,2.6,1],[4.6,0.1,1.2],teal);
box("table",[1.55,0.81,-2],[1.6,0.09,0.95],wood);
for(const x of [0.9,2.2]) for(const z of [-2.34,-1.66])
  box("leg"+x+"_"+z,[x,0.42,z],[0.08,0.76,0.08],wood);
box("ceramic",[1.55,1.06,-2],[0.41,0.41,0.41],[0.82,0.86,0.91],"sphere");
const occluders=entities.filter(e=>e.shape==="box").map(e=>e.id);
box("player",[0,0.51,3],[0.55,1,0.55],[0.78,0.19,0.06],"sphere");
const scene={
  version:1,gravity:[0,0,0],camera:{eye:[4,2.3,8],target:[0,1,0],fov:48},
  lighting:{direction:[0.8,0.65,0.25],intensity:2.3,shadows:true,
    points:[{position:[0,2.4,-2],color:[1,0.69,0.37],range:4,intensity:1.6}],
    environment:{outside:{sky:[0.38,0.49,0.69],ground:[0.19,0.16,0.13]},
      adaptation_seconds:0.35,
      contacts:[{entity:"player",offset:[0,-0.49,0],radius:0.46,height:0.12,strength:0.45},
        {entity:"ceramic",offset:[0,-0.2,0],radius:0.25,height:0.07,strength:0.55}],
      zones:[{min:[-3,0,-4.5],max:[3,3.1,0.15],fade:0.9,
        light:{sky:[0,0,0],ground:[0,0,0],exposure_ev:0.8},
        bake:{position:[0,1.45,-1.5],occluders,samples:1024}}]}},
  instances:[{id:"indoor",source:"prefabs/seat.json",position:[0.45,0.04,-1.5]}],
  entities
};
if(process.argv.includes("--lightmap")){
  scene.lighting.environment.lightmap={origin:[-2.89,.04,-4.39],axis:"y",
    size:[5.78,4.88],thickness:.08,resolution:16,bake:{occluders,samples:256}};
}
if(process.argv.includes("--lightmaps")){
  const bake={occluders,samples:256},thickness=.08,resolution=16;
  scene.lighting.environment.lightmaps=[
    {origin:[-2.89,.04,-4.39],axis:"y",size:[5.78,4.88],thickness,resolution,bake},
    {origin:[-2.89,.04,-4.4],axis:"z",size:[5.78,3.05],thickness,resolution,bake},
    {origin:[-2.9,.04,-4.39],axis:"x",size:[3.05,4.88],thickness,resolution,bake}
  ];
}
if(process.argv.includes("--hdr")||process.argv.includes("--reflections")||process.argv.includes("--reflection-pair"))await (await import("../../../tools/reflection-fixture.mjs")).addReflections(root,scene,occluders);
if(process.argv.includes("--hdr"))await (await import("../../../tools/hdr-fixture.mjs")).addHDR(root,scene);
if(process.argv.includes("--reflection-pair")){
  const env=scene.lighting.environment;
  env.reflections=[{...env.reflection,max:[2.9,3.1,1],fade:1},
    {position:[0,1.3,2],min:[-4,0,0],max:[4,4,7],fade:1,resolution:16,
      bake:{occluders,samples:64}}];
  delete env.reflection;
}
if(process.argv.includes("--atlas")||process.argv.includes("--dense-atlas"))await (await import("../../../tools/atlas-fixture.mjs")).atlasFixture(root,scene,process.argv.includes("--dense-atlas"));
if(process.argv.includes("--shared-hdr"))await (await import("../../../tools/hdr-fixture.mjs")).addSharedHDR(root,scene);
if(process.argv.includes("--directional"))scene.lighting.environment.directional=true;
if(process.argv.includes("--window-probe")){
 const zones=scene.lighting.environment.zones,window=structuredClone(zones[0]);
 Object.assign(window,{min:[1.85,.8,-1.4],max:[2.85,2,-.5],fade:.5});
 window.bake.position=[2.25,1.22,-.95];
 zones.push(window);
}
const seat={version:1,entities:[
  {id:"seat",position:[0,0.23,0],scale:[0.45,0.46,0.45],color:[...teal,1],
   components:{actions:{sit:{approach:[-1,0.5,0],reach:0.8,
     effect:{kind:"hold",slot:"seat",anchor:[0,1.59,0],pose:"sit",yaw:1.5708}}}}}
]};
const terrace={version:1,gravity:[0,0,0],camera:{eye:[2,1.7,4],target:[0,0.65,0]},
  lighting:{environment:{outside:scene.lighting.environment.outside}},
  entities:[entities.find(e=>e.id==="street"),{...entities.find(e=>e.id==="player"),position:[0,0.51,0]}],
  instances:[{id:"outdoor",source:"../prefabs/seat.json",position:[0.45,0,0]}]};
const districts={version:1,id:"daylight",revision:1,start:"cafe",districts:[
  {id:"cafe",scene:"scene.json",bounds:[-3,-5,3,4],entry:[0,0.51,3]},
  {id:"terrace",scene:"scenes/terrace.json",bounds:[-3,-2,3,2],entry:[0,0.51,0]}
]};
const route=[
  {ticks:1,capture:true},
  {ticks:48,input:{z:-1},camera:{eye:[0,1.7,3.5],target:[0,1,-2]},capture:true},
  {ticks:42,input:{z:-1},camera:{eye:[-1,1.55,-0.4],target:[1,1,-2]},capture:true},
  {ticks:1,input:{interact:true},capture:true,checks:[{path:["hud","message"],equals:"Seated at indoor/seat"}]},
  {ticks:1},
  {ticks:1,input:{interact:true},checks:[{path:["hud","message"],equals:"Standing"}]},
  {ticks:1,camera:{eye:[0.68,1.38,-1.1],target:[1.55,1,-2],fov:42},capture:true},
  {ticks:90,input:{z:1},camera:null,checks:[{entity:"player",path:["position","2"],min:2.99,max:3.01}]},
  {district:"terrace",ticks:1,input:{interact:true},capture:true,checks:[{path:["hud","message"],equals:"Seated at outdoor/seat"}]},
  {ticks:1},
  {ticks:1,input:{interact:true},checks:[{path:["hud","message"],equals:"Standing"}]}
];
for (const [file,data] of [["scene.json",scene],["route.json",route],["prefabs/seat.json",seat],["scenes/terrace.json",terrace],["districts.json",districts]])
  await writeFile(join(root,file),JSON.stringify(data,null,2)+"\n");
console.log(root);
