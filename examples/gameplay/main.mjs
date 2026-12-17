import {createShift} from './cafe.mjs'
import {drawCafe} from './art.mjs'
import {planPasses,runPasses} from '../../web/gameplay/render-graph.mjs'
import {createSequence} from '../../web/gameplay/sequence.mjs'

const $=id=>document.getElementById(id)
const ctx=document.querySelector('canvas').getContext('2d')
const names={market:'Рынок',pantry:'Кладовая',cook:'Кухня',serve:'Подача'}
const key='mauri.lighthouse.shift.1'
let game,paused=false,audio,elapsed=0,last=0,ending,visualTick=0
try{
  const saved=localStorage.getItem(key)
  if(saved){game=createShift(JSON.parse(saved));paused=!!game.state().actor}
}catch{/* Storage disabled or invalid replay. */}
game??=createShift()

function persist(){
  try{localStorage.setItem(key,JSON.stringify(game.save()))}catch{/* In-memory play still works. */}
}
function chime(gain){
  if(!audio)return
  const node=audio.createOscillator(),level=audio.createGain(),start=audio.currentTime
  node.frequency.value=660
  node.frequency.setValueAtTime(880,start+.12)
  level.gain.value=.08*gain
  level.gain.exponentialRampToValueAtTime(.0001,start+.6)
  node.connect(level).connect(audio.destination)
  node.start()
  node.stop(start+.65)
}
const passes=planPasses([
  {id:'harbor',reads:['scene'],writes:['image']},
  {id:'grade',reads:['image','scene'],writes:['frame']},
],[],['scene'])
const handlers={
  harbor({scene}){
    const z=scene.zoom
    ctx.save()
    ctx.translate(480*(1-z),240*(1-z))
    ctx.scale(z,z)
    drawCafe(ctx,scene)
    ctx.restore()
    return {image:ctx.canvas}
  },
  grade({image,scene}){
    if(scene.rain||scene.phase==='won'){
      ctx.fillStyle=scene.rain?'#18366742':'#ffac431a'
      ctx.fillRect(0,0,image.width,image.height)
    }
    return {frame:image}
  },
}
function render(s,dt=0){
  const won=s.phase==='won'
  if(won&&!ending)ending=createSequence({keys:[
    {time:0,position:[0,0],zoom:1,gain:1},
    {time:1,position:[0,0],zoom:1.12,gain:.7},
  ],events:[{id:'bell',time:.1}]})
  const shot=ending?.advance(dt)
  if(shot?.events.includes('bell'))chime(shot.gain)
  visualTick+=Math.round(dt*10)
  runPasses(passes,{scene:{...s,tick:visualTick,zoom:shot?.zoom??1}},handlers)
  $('coins').textContent=s.accounts.cafe.coins+([3,4].includes(s.accounts.cafe.coins)?' монеты':' монет')
  const status=paused?'Пауза':won?'Суп подан! Прибыль за смену +'+(s.accounts.cafe.coins-4):
    s.actor?s.actor+' · '+names[s.phase]:'Гость ждёт рыбный суп'
  if($('status').textContent!==status)$('status').textContent=status
  $('route').textContent=s.plan.map(id=>names[id]).join(' → ')
  document.querySelector('progress').value=s.progress
  const limit=s.limit
  $('order').textContent=won||limit?'Новая смена':s.actor?'Готовим…':s.tick?'Продолжить заказ':'Принять заказ'
  $('order').disabled=(!limit&&!!s.actor)||paused
  $('storm').textContent=s.rain?'Вернуть солнце':'Вызвать шторм'
  $('shift').textContent=s.absent?'Вернуть Мирона':'Отпустить Мирона'
  $('pause').textContent=paused?'Продолжить':'Пауза'
  $('pause').disabled=!s.actor
  $('cancel').disabled=limit||!s.actor||paused
  $('storm').disabled=$('shift').disabled=paused||won||limit
  $('hint').textContent=won?'Гость заплатил 8 монет. Попробуйте другой маршрут.':(s.rain?'Кладовую затопило. На рынке рыба стоит 3 монеты. ':'Рыба в кладовой стоит 1 монету. ')+(s.absent?'Лея работает одна.':'Лея готовит, Мирон доставляет.')
}
function input(op){
  if($(op).disabled)return
  if(globalThis.AudioContext){audio??=new AudioContext();audio.resume().catch(()=>{})}
  if(op==='pause')paused=!paused
  else if(op==='order'&&(ending||game.state().limit)){ending?.cancel();ending=null;game=createShift()}
  else game.command(op)
  persist()
  render(game.state())
}
for(const b of document.querySelectorAll('button'))b.onclick=()=>input(b.id)
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.repeat)input('pause')
})
function frame(t){
  const dt=Math.min(100,t-last)
  last=t
  if(!paused){
    elapsed+=dt
    if(elapsed>=100){
      elapsed-=100
      game.step()
      const s=game.state()
      if(s.actor||s.phase==='won'&&!ending)persist()
      render(s,.1)
    }
  }
  requestAnimationFrame(frame)
}
globalThis.game={state:()=>({...game.state(),paused})}
render(game.state())
requestAnimationFrame(frame)
