import {createSession} from './session.mjs'
import {currentRow, hash} from './rules.mjs'
import {createSea} from './art.mjs'
import {createHost} from './host.mjs'
import level from './islands.tilemap.json' with {type:'json'}
import {createTilemap} from '../../web/2d/tilemap.mjs'
import {createTap} from '../../web/2d/tap.mjs'
import {createSound} from '../../web/2d/sound.mjs'
import {createPlayer,tween,easeInOutQuad} from '../../web/2d/motion.mjs'

const el = name => document.getElementById(name)
const label = i => i < 0 ? 'за бортом' : 'ABCDEFGH'[i%8]+(1+(i>>3))
const count = s => s.people.filter(i=>i<0).length

async function start() {
  const board = el('game')
  const sea = createSea(board)
  const map = createTilemap(level)
  const sound = createSound({master:0.08})
  const listeners = new AbortController()
  const pauses = new Set()
  const bind = (node,type,fn) => node.addEventListener(type,fn,{signal:listeners.signal})
  let session, replay, animation, previous, frame, cursor=-1, progress=1
  let muted=false, platformMute=false, disposed=false
  const host = createHost({
    onPause: yes => pause('platform',yes),
    onMute: yes => {platformMute=yes; sound.mute(muted||yes)}
  })
  try { session=createSession(await host.load()) }
  catch { session=createSession() }

  function note(hz) {
    sound.unlock().then(ok=>{if(ok&&!disposed)sound.tone(hz,90)}).catch(()=>{})
  }
  function message(s,p) {
    if(replay) return 'Повтор маршрута · ход '+s.turn
    if(s.status==='won') return 'Все на борту! Архипелаг эвакуирован.'
    if(s.status==='lost') return 'Волна накрыла маршрут. Попробуйте другой путь.'
    if(!session.selected) return 'Выберите катер '+label(s.boat)+', затем проложите путь до трёх клеток.'
    if(!p) return 'Выберите точку. Чтобы спасти человека, остановитесь на его клетке.'
    const n=p.next
    return [label(p.path.at(-1)),p.events.some(e=>e.type==='push')?'Течение → '+label(n.boat):'',
      n.status==='lost'?'Опасно! Миссия будет потеряна':n.status==='won'?'Спасение всех троих':count(n)>count(s)?'Спасено ещё '+(count(n)-count(s)):'Путь свободен'
    ].filter(Boolean).join(' · ')
  }
  function draw() {
    if(disposed || !session)return
    const s=session.state, p=session.preview
    sea.draw(s,{selected:session.selected,targets:session.targets,preview:p,cursor,progress,previous})
    el('turn').textContent=String(Math.min(s.turn+1,12)).padStart(2,'0')
    el('rescued').textContent=String(count(s))
    el('tide').textContent=(currentRow(s)+1)+' →'
    el('message').textContent=message(s,p)
    el('confirm').disabled=!p || !!replay || pauses.size>0
    el('cancel').disabled=!(session.selected||replay||animation)
    el('replay').disabled=!!replay || !s.turn || !!animation
    el('soundLabel').textContent=muted?'Без звука':'Звук'
    el('sound').setAttribute('aria-pressed',String(!muted))
    el('pause').hidden=!pauses.size
    board.setAttribute('aria-label','Катер '+label(s.boat)+(cursor<0?'':', курсор '+label(cursor))+' · '+message(s,p))
  }
  function pause(reason,yes){
    if(yes){pauses.add(reason); sound.pause(reason)}
    else {pauses.delete(reason);sound.resume(reason)}
    if(pauses.size){animation?.pause();cancelAnimationFrame(frame)}
    else if(animation?.paused){animation.resume();frame=requestAnimationFrame(tick)}
    draw()
  }
  function stop() {
    cancelAnimationFrame(frame)
    animation?.cancel()
    animation=previous=null
    progress=1
    if(replay)session=createSession(replay)
    replay=null
  }
  function tick(now) {
    if(!animation || pauses.size)return
    animation.advance(now)
    if(!animation.active){
      animation=previous=null
      if(replay && session.state.turn<replay.length){playNext();return}
      replay=null
    } else frame=requestAnimationFrame(tick)
    draw()
  }
  function commit(){
    if(!session.preview || pauses.size || animation)return
    previous=session.state
    if(!session.confirm(previous.turn))return
    const s=session.state
    cursor=-1
    if(!replay){
      host.save(session.actions)
      if(s.status!=='playing')host.finish(s.status==='won',s.turn,count(s))
      note(count(s)>count(previous)?784:392)
    }
    progress=0
    animation=createPlayer(tween(replay?640:280,t=>{progress=t},easeInOutQuad))
    frame=requestAnimationFrame(tick)
    draw()
  }
  function playNext(){
    session.pick(session.state.boat)
    session.pick(replay[session.state.turn])
    commit()
  }
  function pick(i){
    if(pauses.size||animation||replay||i<0||i>63)return
    cursor=i
    session.pick(i)
    note(session.preview?523:330)
    draw()
  }
  const tap=createTap(board,(x,y)=>{
    const {col,row}=map.worldToCell(x*map.width*level.tileWidth/board.width,y*map.height*level.tileHeight/board.height)
    if(col>=0&&col<8&&row>=0&&row<8)pick(row*8+col)
  })
  function restart(){
    stop();session.restart();cursor=-1
    host.save([]);host.restart();draw()
  }
  function cancel(){stop();session.cancel();cursor=-1;draw()}
  bind(el('confirm'),'click',commit)
  bind(el('cancel'),'click',cancel)
  bind(el('restart'),'click',restart)
  bind(el('resume'),'click',()=>pause('menu',false))
  bind(el('replay'),'click',()=>{
    if(pauses.size||animation||!session.state.turn)return
    replay=session.actions;session=createSession();playNext()
  })
  bind(el('sound'),'click',()=>{
    muted=!muted;sound.mute(muted||platformMute);if(!muted)note(440);draw()
  })
  bind(window,'mauri-pause',event=>pause('desktop',event.detail))
  bind(document,'visibilitychange',()=>pause('hidden',document.hidden))
  function key(code) {
    if(code==='Escape'){
      if(replay||session.selected||animation)cancel()
      else pause('menu',!pauses.has('menu'))
      return
    }
    if(pauses.size||animation)return
    if(cursor<0)cursor=session.state.boat
    if(code==='Enter'||code==='Space'){
      if(session.preview && cursor===session.preview.path.at(-1))commit()
      else pick(cursor)
      return
    }
    if(code==='ArrowRight'&&cursor%8<7)cursor++
    if(code==='ArrowLeft'&&cursor%8>0)cursor--
    if(code==='ArrowUp'&&cursor>=8)cursor-=8
    if(code==='ArrowDown'&&cursor<56)cursor+=8
    draw()
  }
  bind(window,'keydown',e=>{
    if(!host.canUseKey(e.key)||e.repeat||e.altKey||e.ctrlKey||e.metaKey)return
    if(e.code==='KeyP'){pause('menu',!pauses.has('menu'));return}
    const shortcut={KeyN:'restart',KeyM:'sound',KeyR:'replay'}[e.code]
    if(shortcut&&!pauses.size){el(shortcut).click();return}
    if(e.code.startsWith('Arrow'))board.focus({preventScroll:true})
    if(e.target.tagName==='BUTTON'&&['Enter','Space'].includes(e.code))return
    if(['Enter','Space','Escape','ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.code)){
      e.preventDefault();key(e.code)
    }
  })
  let poll,held=[]
  const bindings={0:'Enter',1:'Escape',9:'Escape',12:'ArrowUp',13:'ArrowDown',14:'ArrowLeft',15:'ArrowRight'}
  function gamepad(){
    clearInterval(poll)
    const pad=Array.from(navigator.getGamepads?.()??[]).find(Boolean)
    if(!pad){held=[];return}
    for(const [i,code] of Object.entries(bindings)){
      const down=!!pad.buttons[i]?.pressed
      if(down&&!held[i])key(code)
      held[i]=down
    }
    poll=setInterval(gamepad,50)
  }
  bind(window,'gamepadconnected',gamepad)
  gamepad()
  if(document.hidden)pause('hidden',true)
  draw()
  host.ready()
  return {
    state:()=>({...session.state,hash:hash(session.state),actions:session.actions,preview:session.preview,selected:session.selected,paused:!!pauses.size,replaying:!!replay}),
    restart,
    dispose(){
      disposed=true;stop();clearInterval(poll);listeners.abort();tap.dispose();sea.dispose();sound.dispose();host.dispose()
    }
  }
}
start().then(game=>{globalThis.game=game})
