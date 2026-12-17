import {createQuarry} from './quarry.mjs'
const ctx=document.querySelector('canvas').getContext('2d')
const key='mauri.quarry.1',held=new Set(),pointer=new Map()
let q=createQuarry()
try{
  const s=JSON.parse(localStorage.getItem(key))
  if(s&&[s.x,s.y,s.tick,s.vx,s.vy].every(Number.isFinite))q.restore(s)
}catch{q=createQuarry()}
function save(){try{localStorage.setItem(key,JSON.stringify(q.snapshot()))}catch{}}
function reset(){q=createQuarry();save()}
document.querySelector('#reset').onclick=reset
const controls=[...document.querySelectorAll('[data-key]')]
for(const b of controls){
  b.onpointerdown=e=>{b.setPointerCapture(e.pointerId);pointer.set(e.pointerId,b.dataset.key)}
  b.onlostpointercapture=e=>pointer.delete(e.pointerId)
  b.oncontextmenu=e=>e.preventDefault()
  b.onclick=e=>{if(!e.detail){held.add(b.dataset.key);setTimeout(()=>held.delete(b.dataset.key),100)}}
}
onkeydown=e=>{
  if(e.code==='KeyR')reset()
  if(!controls.some(b=>b.dataset.key===e.code))return
  if(e.code==='Space'&&e.target.tagName==='BUTTON'&&e.target.matches(':focus-visible'))return
  e.preventDefault();held.add(e.code)
}
onkeyup=e=>held.delete(e.code)
onblur=()=>{held.clear();pointer.clear();save()}
onpagehide=save
const down=code=>held.has(code)||[...pointer.values()].includes(code)
function rect(x,y,w,h,c){ctx.fillStyle=c;ctx.fillRect(Math.round(x),Math.round(y),w,h)}
function draw(){
  const s=q.state(),h=s.hero,cam=Math.min(256,Math.max(0,Math.floor(h.x)-112))
  const sky=ctx.createLinearGradient(0,0,0,105)
  sky.addColorStop(0,'#625988');sky.addColorStop(.8,'#fd9971');sky.addColorStop(1,'#ffda87')
  rect(0,0,320,144,sky)
  ctx.fillStyle='#ffe6a1';ctx.beginPath();ctx.arc(245-cam*.16,45,19,0,Math.PI*2);ctx.fill()
  for(let i=0;i<2;i++)for(let x=0;x<321;x+=3){
    const n=x+cam*(i?.48:.22)
    const y=55+i*26+Math.round(Math.cos(n/18)*11+Math.cos(n/9)*4+Math.sin(n/36)*13)
    rect(x,y,3,144,i?'#51466e':'#9c637c')
  }
  ctx.save();ctx.translate(-cam,0)
  for(let x=28;x<555;x+=81){
    rect(x,67,4,45,'#403358');rect(x-9,67,24,3,'#403358')
    rect(x+10,70,1,9,'#403358');rect(x+9,79,3,4,'#ffe882')
  }
  rect(544,70,2,42,'#d0f4d6');rect(546,70,14,9,'#6dffca')
  rect(0,112,576,32,'#241f3d')
  for(const {x,y,kind} of s.tiles){
    if(kind==='water')continue
    const stone=kind==='stone'
    rect(x,y,15,15,stone?'#50374f':'#a35243')
    rect(x,y,16,3,stone?'#c68568':'#ffd16a')
    rect(x+2,y+4,5,3,stone?'#7e4c57':'#ff9e44')
    rect(x+9,y+10,4,3,stone?'#372b48':'#f57546')
  }
  rect(h.x,h.y+5,9,9,'#15384f');rect(h.x+1,h.y+2,8,6,'#ffd1a2')
  rect(h.x+(s.facing===1?7:1),h.y+4,2,2,'#1d1a33')
  rect(h.x-1,h.y,12,3,'#fca229');rect(h.x+1,h.y-2,7,3,'#ffcc53')
  ctx.strokeStyle='#ffce90';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(h.x+5,h.y+7);ctx.lineTo(s.hand.x,s.hand.y);ctx.stroke()
  rect(s.hand.x,s.hand.y-7,2,10,'#532d3a');rect(s.hand.x-3,s.hand.y-7,8,3,'#ace7df')
  for(const {x,y,kind} of s.tiles)if(kind==='water'){
    rect(x,y,16,16,'#19b3d28a');if(y===80)rect(x,y,16,2,'#80f6ed')
  }
  ctx.restore()
  const msg=s.won?'Флажок найден!  ·  R — начать заново':'Доберитесь до флажка. Стрелки — идти, X — разбить медь, пробел — прыгнуть.'
  const out=document.querySelector('output')
  if(out.textContent!==msg)out.textContent=msg
}
let last=0,elapsed=0
function update(now){
  elapsed+=Math.min(100,now-last);last=now
  while(elapsed>=1000/60){
    if(!q.state().won){
      q.step({left:down('ArrowLeft'),right:down('ArrowRight'),jump:down('Space'),breakBlock:down('KeyX')})
      if(q.state().won||q.state().tick%60===0)save()
    }
    elapsed-=1000/60
  }
  draw();requestAnimationFrame(update)
}
globalThis.game={state:()=>q.state(),snapshot:()=>q.snapshot()}
requestAnimationFrame(update)
