import {renderer} from '@draw'
import {model} from '@model'
import {atlas} from './atlas.mjs'

const $=id=>document.getElementById(id)
const board=Uint8Array.from({length:64},(_,i)=>[6,11,13,19,20,29,33,34,41,52,53,58].includes(i)?3:(i*13+(i>>3))%3)
for(const [i,f] of [[2,4],[5,6],[7,5],[9,7],[12,4],[15,7],[18,5],[24,4],[27,6],[31,4],[37,7],[42,4],[47,5],[51,7],[61,6]]) board[i]|=f<<2
const cost=board.map(v=>v>>2?0:v===3?2:1)
const water=Array.from(cost.keys()).filter(i=>cost[i])
const cell=i=>String.fromCharCode(65+i%8)+(1+(i>>3))
const hash=bytes=>{let x=2166136261;for(const b of bytes)x=Math.imul(x^b,16777619);return x>>>0}
async function boot(){
  $('variant').textContent={js:'JS',rust:'Rust / WASM',phaser:'Phaser 4.2.1',phaser43:'Phaser 4.3.0'}[VARIANT]
  const {solve,compose,path,list}=await model(board,cost)
  const {draw,canvas}=await renderer($('map'),atlas())
  let start=49,goal=14,mode=0,progress=0,auto=false,moving=false,raf=0,begin=0,travel=0
  let last=0,frames=0,sprites=0,draws=0
  function render(t,m,p){
    sprites=compose(t,m,p)
    draw(list,sprites)
    draws++
  }
  function route(){
    solve(start,goal)
    $('status').textContent=mode===3?'Обзор карты · 4 096 клеток':
      cell(start)+' → '+cell(goal)+'    ·    Расход '+path[goal]+'    ·    Пройдено '+travel
    $('go').disabled=goal===start||moving||auto||mode===3
    $('auto').textContent=auto?'Пауза':'Автоход'
    $('auto').disabled=mode===3
    $('hint').hidden=mode===3
  }
  function tick(now){
    raf=0
    if(moving){
      progress=Math.floor((now-begin)*4)
      if(progress>=(path[64]-1)*1000){
        travel+=path[64]-1
        start=goal
        goal=auto?(goal===14?49:14):start
        progress=0
        moving=auto
        begin=now
        route()
      }
    }
    render(Math.floor(now*.06)%60000,mode,Math.max(progress,0))
    frames++
    if(moving||mode){
      if(now-last>600){
        $('fps').textContent=Math.round(frames*1000/(now-last))+' FPS · '+sprites+' спрайтов'
        frames=0
        last=now
      }
      wake()
    }else $('fps').textContent=sprites+' спрайтов'
  }
  function wake(){
    if(!raf&&!document.hidden)raf=requestAnimationFrame(tick)
  }
  function stop(){cancelAnimationFrame(raf);raf=0}
  function preview(i){
    if(moving||mode===3||!cost[i])return
    goal=i
    route()
    wake()
  }
  function sail(){
    if(goal===start||mode===3||moving)return
    moving=true
    last=begin=performance.now()
    frames=0
    route()
    wake()
  }
  function reset(){
    start=49;goal=14;travel=progress=frames=0;moving=auto=false
    last=performance.now()
    mode=$('mode').selectedIndex
    route()
    wake()
  }
  $('reset').onclick=reset
  $('mode').onchange=reset
  $('go').onclick=sail
  $('auto').onclick=()=>{
    auto=!auto
    if(auto){
      if(goal===start)goal=start===14?49:14
      sail()
    }else{moving=false;progress=0}
    route()
    wake()
  }
  canvas.onpointerdown=e=>{
    const rect=canvas.getBoundingClientRect()
    const u=((e.clientX-rect.left)*960/rect.width-480)/108
    const v=((e.clientY-rect.top)*640/rect.height-123)/56
    const x=Math.round(v+u),y=Math.round(v-u)
    if(x>=0&&x<8&&y>=0&&y<8)preview(y*8+x)
  }
  $('map').onkeydown=e=>{
    if(e.key==='Enter'){sail();return}
    const d={ArrowUp:-8,ArrowDown:8,ArrowLeft:-1,ArrowRight:1}[e.key]
    if(!d)return
    e.preventDefault()
    let i=goal
    do{
      if((d===1&&i%8===7)||(d===-1&&i%8===0))return
      i+=d
    }while(i>=0&&i<64&&!cost[i])
    preview(i)
  }
  document.onvisibilitychange=()=>{
    if(document.hidden)stop()
    else{begin=performance.now()-progress/4;wake()}
  }
  route()
  render(0,0,0)
  $('fps').textContent=sprites+' спрайтов'
  // Same deterministic command stream at all refresh rates. No instrumentation
  // inside the renderer and no pixel readback during timed runs.
  function frame(n,m){
    const phase=n%480
    solve(phase<240?49:14,phase<240?14:49)
    render(n%60000,m,Math.floor((phase%240)*(path[64]-1)*1000/240))
    return sprites
  }
  function sample(n,m){
    stop()
    frame(n,m)
    return [hash(path),sprites,hash(list.subarray(0,3*sprites)),
      hash(canvas.getContext('2d').getImageData(0,0,960,640).data)]
  }
  function smoke(){
    const a=sample(0,0), b=sample(120,0), c=sample(240,0)
    const ok=a[1]>79&&a[3]!==b[3]&&a[0]!==c[0]&&path[65]===14
    return {ok,variant:VARIANT,a,b,c}
  }
  function routes(n){
    let sum=0
    for(let i=0;i<n;i++){
      const to=water[(i*13+5)%water.length]
      const result=solve(water[i%water.length],to)
      sum+=result[to]+result[64]
    }
    return sum
  }
  window.tide={ready:true,frame,sample,smoke,routes,stop,get draws(){return draws},get goal(){return goal}}
}
boot().catch(err=>{$('status').textContent=String(err);throw err})
