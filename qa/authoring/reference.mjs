// Scripted calibration only. Run from the development checkout against a fresh trial.
import {spawnSync} from 'node:child_process'
import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
const base=resolve(process.argv[2]),root=join(base,'game')
if(JSON.parse(await readFile(join(base,'trial.json'))).kind!=='scripted')throw Error('Calibration requires scripted trial')
function invoke(args,fail=false){
  const r=spawnSync(process.execPath,[join(base,'sdk/qa/authoring/trial.mjs'),...args],{encoding:'utf8',maxBuffer:16e6})
  if(r.error||r.status!==(fail?1:0))throw Error(r.error??r.stderr)
  return fail?r.stderr:JSON.parse(r.stdout.trim().split('\n').at(-1))
}
const cli=(...args)=>invoke(['cli',base,...args])
cli('new')
for(const dir of ['sources','prefabs'])await mkdir(join(root,dir),{recursive:true})
const model=join(root,'sources/sign.glb')
await copyFile(join(base,'materials/sign.glb'),model)
invoke(['cli',base,'import',model,'sign'],true)
await copyFile(join(base,'materials/original.glb'),model)
cli('import',model,'sign')
const manifest=join(root,'Cargo.toml')
await writeFile(manifest,(await readFile(manifest,'utf8')).replace('default-features = false','default-features = true'))
await copyFile(new URL('reference.rs',import.meta.url),join(root,'src/logic.rs'))
const cream=[.95,.84,.65],sea=[.05,.42,.42],clay=[.77,.26,.12],oak=[.57,.32,.15],dark=[.12,.19,.23],gold=[1,.72,.19],leaf=[.22,.52,.26]
const box=(id,position,scale,color,solid=false)=>({id,position,scale,color:[...color,1],shape:'box',...(solid?{body:{kind:'fixed'}}:{})})
const ball=(...args)=>({...box(...args),shape:'sphere'})
const furniture=[
  {...box('seat',[0,.44,0],[.64,.12,.62],sea,true),components:{actions:{sit:{approach:[-1.875,2.17,0],reach:.82,
    effect:{kind:'hold',slot:'seat',anchor:[0,4.5,0],pose:'sit',yaw:0}}}}},
  box('back',[0,.77,.29],[.64,.64,.08],sea,true),
  box('support',[0,.2,0],[.41,.4,.39],oak,true),
  box('table',[0,.75,-.84],[1.02,.09,.7],oak,true),
  box('leg',[0,.36,-.84],[.18,.72,.18],dark,true),
  box('cup',[.22,.89,-.75],[.13,.17,.13],cream),
  ball('pot',[-.22,.91,-.93],[.2,.24,.2],clay),
  ball('sprig',[-.22,1.1,-.93],[.15,.27,.15],leaf)]
const entities=[
  box('street',[0,-.16,4],[20,.32,8], [.69,.63,.52],true),
  box('floor',[0,-.16,-5],[10,.32,10], [.81,.65,.45],true),
  box('left',[-3,1.7,0],[4,3.4,.22],cream,true),box('right',[3,1.7,0],[4,3.4,.22],cream,true),
  box('west',[-5,2,-5],[.2,4,10],cream,true),box('east',[5,2,-5],[.2,4,10],cream,true),
  box('rear',[0,2.8,-10],[10,5.6,.2],sea,true),
  box('landing',[0,1,-9],[8,2,2],oak,true),
  box('lamp',[2,2.1,-2],[.52,.25,.52],cream),
  box('counter',[-3,.5,-3],[2,1,3],sea,true),
  box('countertop',[-3,1.06,-3],[2.1,.13,3.1],oak),
  box('plinth',[0,2.33,-9.75],[1.1,.66,.48],cream),
  {id:'exhibit',shape:'mesh',asset:'assets/sign.glb',position:[0,2.66,-9.7]},
  {...box('player',[0,.708,4],[.36,1.4,.36],dark),visible:false,body:{kind:'kinematic',character:{step_height:.22,step_width:.09,max_slope_degrees:40,snap_distance:.24}}},
  box('coat',[0,0,0],[.48,.64,.34],clay),ball('head',[0,0,0],[.44,.46,.44],cream),
  box('cap',[0,0,0],[.48,.13,.46],gold),...['l','r'].map(id=>box('shoe-'+id,[0,0,0],[.2,.43,.25],dark))]
for(let i=0;i<14;i++){
  const h=(i+1)*2/14
  entities.push(box('step'+i,[0,h/2,-3-(i+.5)*5/14],[2,h,5/14],i%2?oak:[.65,.4,.19],true))
}
for(const x of [-3,3]){
  entities.push(box('glass'+x,[x,1.61,.13],[2.98,1.69,.05],dark),
    box('sill'+x,[x,.76,.22],[3.15,.11,.3],sea),
    box('frame'+x,[x,1.62,.18],[.07,1.72,.08],cream))
  for(let j=0;j<3;j++){
    const px=x+j-1
    entities.push(box('planter'+px,[px,.96,.29],[.37,.32,.34],clay),ball('bush'+px,[px,1.23,.29],[.46,.49,.42],leaf))
  }
}
for(let i=0;i<19;i++){
  const x=(i-9)*.5,c=i%2?cream:sea
  if(Math.abs(x)>1.25)entities.push(box('awning'+i,[x,2.73,.55],[.5,.09,1.16],c),box('trim'+i,[x,2.6,1.1],[.5,.29,.08],c))
}
for(let i=0;i<6;i++)entities.push(box('tile'+i,[0,.002,i*1.25+.5],[1.65,.004,1.18],cream))
for(let i=0;i<4;i++)entities.push(box('art'+i,[-3+i*2,3.6,-9.83],[1.25,1.66,.07],i%2?gold:clay))
for(const side of [-1,1]){
  const x=side*7.6
  entities.push(box('house'+side,[x,2.6,-1.6],[5,5.2,3],side<0?clay:sea,true),
    box('cornice'+side,[x,5.16,-1.6],[5.2,.18,3.25],cream),
    box('border'+side,[side*4.96,1.72,.12],[.14,3.45,.14],oak),
    box('treepot'+side,[side*4,.35,3],[.9,.7,.9],clay,true),
    box('trunk'+side,[side*4,1.38,3],[.2,1.9,.2],oak),
    ball('tree'+side,[side*4,2.66,3],[1.75,2.14,1.75],leaf),
    ball('branch'+side,[side*4.52,2.43,3.1],[1.15,1.44,1.15],[.3,.6,.24]),
    box('rail'+side,[side*1.13,1.45,-5.5],[.12,2.9,5],cream,true))
  for(const dx of [-1,1])for(const y of [1.36,3.8]){
    const id=side+'_'+dx+'_'+y
    entities.push(box('window'+id,[x+dx,y,-.07],[1.24,1.58,.12],dark),
      box('ledge'+id,[x+dx,y-.8,.01],[1.42,.12,.22],cream),
      box('bar'+id,[x+dx,y,0],[.06,1.6,.06],cream))
  }
}
for(let i=0;i<2;i++){
  const x=i?3.9:-3.9
  entities.push(box('shelf'+i,[x,1.65,-4],[.68,.1,2.9],oak))
  for(let j=0;j<6;j++)entities.push(box('book'+i+'_'+j,[x,1.96,-5+j*.18],[.42,.52,.15],[cream,clay,sea,gold][j%4]))
}
const scene={version:1,camera:{eye:[0,4,10],target:[0,1,0],fov:53},
  lighting:{direction:[.55,.85,.35],intensity:1.6,shadows:true,points:[{position:[2,2.25,-2],color:[1,.68,.31],range:5,intensity:2}],
    environment:{outside:{sky:[.46,.54,.69],ground:[.23,.18,.15]},contacts:[{entity:'player',offset:[0,-.69,0],radius:.38,height:.15,strength:.45}]}},
  instances:[{id:'indoor',source:'prefabs/set.json',position:[1.2,0,-2]},
    {id:'outdoor',source:'prefabs/set.json',position:[1.2,0,4],overrides:{table:{color:[...sea,1]}}}],entities}
for(const [name,data] of [['prefabs/set.json',{version:1,entities:furniture}],['scene.json',scene]])
  await writeFile(join(root,name),JSON.stringify(data,null,2))
const {previousRevision}=invoke(['conflict',base])
const edit=expectedRevision=>JSON.stringify({expectedRevision,operations:[{op:'patch',id:'lamp',values:{position:[2,2.4,-2]}}]})
invoke(['cli',base,'scene','apply',edit(previousRevision)],true)
const {revision}=cli('scene','inspect',JSON.stringify({id:'lamp'}))
cli('scene','apply',edit(revision))
