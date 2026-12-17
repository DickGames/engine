import {createHost} from '../action-host.mjs'
import {createLights} from '../../web/2d/lights.mjs'
import {createSound} from '../../web/2d/sound.mjs'
import {createLocale} from '../../web/2d/locale.mjs'
import {drawWorld} from './art.mjs'
import {zones} from './zones.mjs'
import {createAdventure} from './model.mjs'
import {route} from './route.mjs'

import {createCoast} from './coast.mjs'

async function start() {
  const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d')
  const el=id=>document.getElementById(id)
  const light=createLights(canvas), sound=createSound({master:0.08})
  const labels=createLocale({ru:{sword:'Меч',crystal:'Кристалл',day:'День',night:'Ночь'}},'ru','ru')
  const stops=new Set(), events=new AbortController()
  const on=(target,type,fn)=>target.addEventListener(type,fn,{signal:events.signal})
  let model,walk=[],muted=false,platformMuted=false,frame=0,disposed=false,notice=''
  const coastKey='lantern:coast'
  let coast=null, checkpoint=null, actions=Promise.resolve()
  function remember(){
    if(coast)checkpoint=coast.save()
    try{localStorage.setItem(coastKey,JSON.stringify({active:!!coast,checkpoint}))}catch{}
  }
  async function switchMap(active,reset=false){
    walk=[]
    if(coast){checkpoint=coast.save();coast.dispose();coast=null}
    if(reset)checkpoint=null
    if(active){
      try{coast=await createCoast(checkpoint)}
      catch{coast=await createCoast()}
      if(disposed){coast.dispose();return}
    }
    remember()
    update()
  }
  function enqueue(action){
    actions=actions.then(()=>{if(!disposed)return action()})
  }
  function explore(fn){
    const scene=coast
    enqueue(async()=>{
      if(stops.size||scene!==coast||scene.state().won)return
      if(await fn(scene)){
        remember()
        const s=scene.state()
        if(s.message)note(s.won?880:523)
      }
      update()
    })
  }
  function pause(reason,yes){
    if(yes){stops.add(reason);sound.pause(reason)}
    else{stops.delete(reason);sound.resume(reason)}
    if(model) update()
  }
  const host=createHost({key:'lantern:v1',onPause:v=>pause('platform',v),
    onMute:v=>{platformMuted=v;sound.mute(muted||v)}})
  try{model=createAdventure({v:1,actions:await host.load()})}
  catch{model=createAdventure();notice='Запись повреждена. Начинаем с пристани.'}
  function note(hz){
    sound.unlock().then(ok=>{if(ok&&!disposed)sound.tone(hz,95)}).catch(()=>{})
  }
  function draw(){
    if(coast)return coast.draw(ctx)
    const s=model.state(),zone=zones[s.zone]
    drawWorld(ctx,zone,s,frame)
    if((s.night||s.zone==='cave')&&!s.won){
      const lights=[{x:s.x*16+8,y:s.y*16+8,radius:65}]
      const segments=[]
      for(const o of s.objects) if(['keeper','exit','crystal','lamp','door'].includes(o.kind))
        lights.push({x:o.x*16+8,y:o.y*16+8,radius:36,intensity:.86})
      for(let y=1;y<11;y++)for(let x=1;x<19;x++)if(zone.rows[y][x]==='#'&&zone.rows[y+1][x]!=='#')
        segments.push([16*x,16*y+15,16*x+16,16*y+15])
      light.draw(ctx,{darkness:.55,lights,segments})
    }
    const target=s.objects.find(o=>o.id==='keeper'&&s.goal.startsWith('Поговорите'))
    if(target){
      ctx.fillStyle='#fff2a0'
      for(let i=0;i<3;i++)ctx.fillRect(target.x*16+5+i,target.y*16-6+i+(frame%8<4?1:0),6-i*2,1)
    }
  }
  function update(){
    el('coast').textContent=coast?'В бухту':'Берег'
    el('hp').hidden=!!coast
    if(coast){
      const s=coast.state()
      el('zone').textContent='Восточный берег'
      el('time').textContent=s.x+' · '+s.y
      el('goal').textContent=s.goal
      el('line').textContent=s.message||'Идите по песчаной тропе на восток. До маяка '+(Math.abs(50-s.x)+Math.abs(8-s.y))+' кл.'
      el('bag').textContent=s.bridge?'Мост готов':s.gathered?'Доски':'Сумка пуста'
      el('overlay').textContent=stops.size?'Пауза':s.won?'Огонь на берегу':''
    }else{
      updateBay()
    }
    el('pause').textContent=stops.has('user')?'Продолжить':'Пауза'
    el('sound').textContent=muted?'Без звука':'Звук'
    el('sound').setAttribute('aria-pressed',String(!muted))
    draw()
  }
  function updateBay(){
    const s=model.state()
    el('zone').textContent=zones[s.zone].title
    el('time').textContent=labels.t(s.night?'night':'day')
    el('hp').textContent='♥'.repeat(s.hp)+'♡'.repeat(5-s.hp)
    el('hp').setAttribute('aria-label','Здоровье '+s.hp+' из 5')
    el('goal').textContent=s.won?'Бухта спасена':s.lost?'Путь окончен':s.goal
    el('line').textContent=notice||s.message||'Подойдите к предмету или коснитесь его. Указатели ведут в соседние места.'
    el('bag').textContent=s.inventory.map(v=>labels.t(v)).join('  ·  ')||'Сумка пуста'
    el('overlay').textContent=stops.size?'Пауза':s.won?'Маяк зажжён':s.lost?'Силы иссякли':''
  }
  function step(dir){
    if(coast)return explore(c=>c.move(...{up:[0,-1],down:[0,1],left:[-1,0],right:[1,0]}[dir]))
    const before=model.state()
    if(stops.size||before.won||before.lost)return
    notice=''
    model.step(dir)
    const s=model.state()
    host.save(model.save().actions)
    if(s.zone!==before.zone||s.won||s.lost)walk=[]
    if(s.won||s.lost)host.finish(s.won,s.turn,s.inventory.length)
    if(s.won||s.inventory.length>before.inventory.length)note(880)
    else if(s.hp<before.hp)note(123)
    else if(s.message)note(392)
    update()
  }
  function restart(){
    if(coast)return enqueue(async()=>{await switchMap(true,true);pause('user',false)})
    walk=[];model=createAdventure();notice='';host.save([]);host.restart();pause('user',false)
  }
  let active=false
  try{
    const record=JSON.parse(localStorage.getItem(coastKey))
    checkpoint=record?.checkpoint
    active=record?.active===true
  }catch{}
  if(active)await switchMap(true)
  on(el('coast'),'click',()=>enqueue(()=>switchMap(!coast)))
  on(el('restart'),'click',restart)
  on(el('pause'),'click',()=>pause('user',!stops.has('user')))
  on(el('sound'),'click',()=>{muted=!muted;sound.mute(muted||platformMuted);note(523);update()})
  on(document,'visibilitychange',()=>pause('background',document.hidden))
  on(window,'keydown',e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||!host.canUseKey(e.key))return
    const dir={KeyW:'up',KeyS:'down',KeyA:'left',KeyD:'right',ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'}[e.code]
    if(dir){e.preventDefault();walk=[];step(dir)}
    else if(!e.repeat){const id={KeyE:'coast',KeyR:'restart',KeyM:'sound',KeyP:'pause'}[e.code];if(id)el(id).click()}
  })
  on(canvas,'pointerdown',e=>{
    if(stops.size||e.button!==0)return
    const r=canvas.getBoundingClientRect()
    const x=Math.floor((e.clientX-r.left)*20/r.width),y=Math.floor((e.clientY-r.top)*12/r.height)
    if(coast)return explore(c=>c.target(x,y))
    walk=route(model.state(),x,y)
    if(walk.length){note(330);step(walk.shift())}
    else if(!model.state().won&&!model.state().lost){notice='Выберите свободную клетку или предмет.';update()}
  })
  const timer=setInterval(()=>{
    if(!stops.size){frame++;if(walk.length)step(walk.shift());else if(frame%2===0)draw()}
  },90)
  globalThis.game={state:()=>({...(coast||model).state(),coast:!!coast,walking:walk.length,paused:!!stops.size}),restart,
    dispose(){disposed=true;coast?.dispose();clearInterval(timer);events.abort();sound.dispose();light.dispose();host.dispose()}}
  update()
  host.ready()
}
start()
