import {createBoxRenderer} from '../../web/3d/boxes.mjs'
import {serve} from './serve.mjs'
import {puppet} from './puppet.mjs'
import {planPasses,runPasses} from '../../web/gameplay/render-graph.mjs'
import {createSeasons} from '../../web/gameplay/seasons.mjs'
import {createDirection} from '../../web/gameplay/direction.mjs'

const $=s=>document.querySelector(s), canvas=$('canvas')
const gpu=createBoxRenderer(canvas), world=createSeasons({seed:777,chunkSize:8})
const direction=createDirection({controls:true,camera:{mode:'group',position:[0,0],zoom:1}})
const saveKey='mauri.harbor.seasons'
try{const s=localStorage.getItem(saveKey);if(s)world.restore(JSON.parse(s))}catch{}
let inset=true,crouch=false,changed=0,time=0,frame=0,active=false
let audio,buses={},terrain=[],serving=0,owner="hand",quality=true
const wood=[.49,.23,.09],ink=[.023,.06,.085],red=[.81,.094,.047],cream=[.97,.87,.64],gold=[1,.54,.06]
function box(p,size,color,extra){return {p,size,color,...extra}}
function landscape(){
  terrain=[]
  const season=world.season(),chunk=world.load(0,0)
  $('#date').textContent=({spring:'Весна',summer:'Лето',autumn:'Осень',winter:'Зима'})[season]+' · день '+(1+world.day())
  const leaves={spring:[.19,.47,.12],summer:[.025,.29,.18],autumn:[.92,.32,.05],winter:[.68,.85,.94]}[season]
  for(const cell of chunk.cells){
    if(cell.terrain==='water'&&cell.mark!=='bridge')continue
    const x=cell.x*2.5-8,z=-6-2.5*cell.y,h=.18+cell.height*.25
    const road=['road','bridge'].includes(cell.mark)
    terrain.push(box([x,h/2,z],[2.5,h,2.5],road?wood:leaves))
    if(!road&&cell.vegetation>0&&cell.y>0){
      terrain.push(box([x,h+.68,z],[.18,1.36,.18],wood),box([x,h+1.4,z],[1.12,1.64,1.12],leaves,{rot:[0,x,0]}))
    }
  }
  for(let i=0;i<27;i++)terrain.push(box([0,.35,1.8-i*.25],[4.2,.26,.235],i%3?wood:[.62,.34,.16]))
  for(const x of [-2,2])for(const z of [-4,-2,0,1.75]){
    terrain.push(box([x,.3,z],[.24,1.44,.24],ink),box([x,1,z],[.28,.1,.28],cream))
  }
  for(let i=0;i<6;i++)terrain.push(box([-4,.5+i,-6],[2.2-i*.16,1,2.2-i*.16],i%2?red:cream))
  terrain.push(box([-4,6.07,-6],[2.4,.24,2.4],ink),box([-4,6.55,-6],[1.1,.86,1.1],gold,{emissive:1.3}),box([-4,7,-6],[1.75,.2,1.75],ink))
  for(let i=0;i<5;i++)terrain.push(box([i*7-16,6+(i%3),-24],[5,.55,1.3],cream))
}
landscape()
function sound(bus,note,seconds){
  if(!audio)return
  const osc=audio.createOscillator(),volume=audio.createGain(),at=audio.currentTime
  osc.frequency.value=note
  volume.gain.setValueAtTime(.04,at)
  volume.gain.exponentialRampToValueAtTime(.0001,at+seconds)
  osc.connect(volume).connect(buses[bus]);osc.start();osc.stop(at+seconds)
}
function finish(){
  serving=serving>=5?6:0
  const sample=direction.interrupt()
  active=false
  $('#shot').textContent='Встреча катера'
  mix(sample)
}
function mix(s){
  $('output').textContent=s.subtitles.map(x=>x.text).join(' ')
  for(const id of ['#season','#pose','#camera','#quality'])$(id).disabled=!s.controls
  for(const [key,bus] of Object.entries(buses))bus.gain.value=s.gains[key]
}
$('#shot').onclick=()=>{
  if(active)return finish()
  if(!audio&&globalThis.AudioContext){
    audio=new AudioContext()
    for(const id of ['music','dialogue','sfx']){
      buses[id]=audio.createGain()
      buses[id].connect(audio.destination)
    }
  }
  audio?.resume()
  active=true
  serving=0;musicTick=-1;crouch=false
  $('#shot').textContent='Пропустить'
  mix(direction.play({id:'arrival',keys:[
    {time:0,mode:'cut',position:[-1,1],zoom:1},
    {time:1,mode:'vehicle',target:'boat',position:[0,0],zoom:1.3},
    {time:4,mode:'group',position:[0,0],zoom:1.4},
    {time:6,mode:'group',position:[0,0],zoom:1}],
    ducks:[{time:.5,until:4,bus:'music',gain:.18}],
    subtitles:[{time:.5,until:4,id:'dock',text:'Причал свободен. Заходи с востока!'}],
    markers:[{time:.5,id:'radio'},{time:4,id:'horn'}]}))
}
$('#season').onclick=()=>{
  world.unload(0,0);world.advanceDay(world.seasonLength);landscape()
  try{localStorage.setItem(saveKey,JSON.stringify(world.snapshot()))}catch{}
}
$('#pose').onclick=()=>{crouch=!crouch;changed=time;$('#pose').textContent=crouch?'Встать':'Присесть'}
$('#quality').onclick=()=>{
  quality=!quality
  $('#quality').textContent=quality?'Отключить отражения':'Включить отражения'
}
$('#camera').onclick=()=>{inset=!inset;$('#camera').textContent=(inset?'Скрыть':'Показать')+' вторую камеру'}
const graph=planPasses([{id:'main',reads:['scene'],writes:['surface']},{id:'deck',reads:['scene','surface'],writes:['frame']}],[],['scene'])
const handlers={
  main({scene}){gpu.render(scene.boxes,{...scene.camera,reflections:quality});return {surface:canvas}},
  deck({scene,surface}){
    if(inset)gpu.render(scene.boxes,{eye:[1,2.2,3.4],target:[-.2,1.65,0],reflections:quality,viewport:[704,16,240,135]})
    return {frame:surface}
  }
}
let previous=performance.now(),musicTick=-1
function draw(now){
  const dt=Math.max(0,Math.min(.1,(now-previous)/1000))
  time+=dt;previous=now
  let s=direction.advance(dt)
  if(s.status==='done'){serving=6;finish();s=direction.sample()}
  if(active){
    mix(s)
    if(Math.floor(s.time)!==musicTick){musicTick=Math.floor(s.time);sound('music',[196,247,294][musicTick%3],.94)}
    for(const m of s.markers)sound(m==='horn'?'sfx':'dialogue',m==='horn'?117:540,.75)
  }
  if(active)serving=s.time
  const boat=4.1+.45*Math.sin(time*.68),y=.26+.08*Math.sin(time*2)
  const boxes=[...terrain,box([boat,y,0],[1.75,.65,3.8],red,{metal:.18}),box([boat,y+.37,0],[1.86,.15,3.9],cream),
    box([boat,y+.86,-.36],[1.36,.85,1.6],ink,{metal:.52,rough:.24}),box([boat,y+1.38,-.36],[1.62,.17,1.91],gold)]
  for(let i=0;i<17;i++){
    const f=(time*1.4+i/17)%1
    boxes.push(box([boat+Math.sin(i*67)*.86,4*f*(1-f)*.43,1.88+f],[.065,.075,.065],[.72,.91,.97]))
  }
  const service=serve(serving,time-changed,crouch)
  owner=service.owner
  boxes.push(...service.boxes,
    ...puppet({t:time,height:1.66,base:[.67,.49,-.87+Math.sin(time)*.9],mode:'walk',carry:false}).boxes)
  const {zoom,position,mode}=s.camera
  const camera=mode==='vehicle'?{eye:[boat+1.3,2.55,2.85],target:[0,1.45,0]}:
    {eye:[3/zoom+position[0],3.1/zoom+position[1],6.2/zoom],target:[.33,1.45,-.5]}
  runPasses(graph,{scene:{boxes,camera}},handlers)
  frame++
  requestAnimationFrame(draw)
}
globalThis.game={state:()=>({frame,inset,crouch,owner,quality,season:world.season(),shot:direction.sample(),mix:Object.values(buses).map(b=>b.gain.value)})}
requestAnimationFrame(draw)
