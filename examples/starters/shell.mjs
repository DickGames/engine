// Named input log, not arbitrary saved state. Each project owns a different key.
export function mount(name,factory){
  const root=document.querySelector('main')
  const key='mauri.starter.'+name+'.1'
  let game=factory(),log=[]
  function replay(commands){
    if(!Array.isArray(commands)||commands.length>4096)throw Error('Invalid command log')
    const next=factory()
    for(const id of commands){
      if(!next.view().actions.some(a=>a.id===id))throw Error('Invalid replay move')
      next.act(id)
    }
    game=next
    log=commands
  }
  try{replay(JSON.parse(localStorage.getItem(key)||'[]'))}catch{replay([])}
  function show(){
    const view=game.view()
    document.title=view.title+' · Mauri'
    root.replaceChildren()
    function add(parent,tag,text){
      const el=document.createElement(tag)
      if(text!=null)el.textContent=text
      parent.append(el)
      return el
    }
    const top=add(root,'header')
    add(top,'small','MAURI   /   '+name.toUpperCase())
    add(top,'b',view.metric)
    add(root,'h1',view.title)
    add(root,'p',view.goal)
    const map=add(root,'section')
    map.style.setProperty('--cols',view.board[0].length)
    for(const row of view.board)for(const tile of row){
      const cell=add(map,'span',tile)
      if(String(tile).trim())cell.className='active'
    }
    const status=add(root,'output',(view.won?'Победа! ':view.lost?'Поражение. ':'')+view.status)
    status.setAttribute('role','status')
    const actions=add(root,'nav')
    for(const [index,a] of view.actions.entries()){
      const b=add(actions,'button',(index+1)+' · '+a.label)
      b.onclick=()=>{
        if(log.length>=4096)return
        game.act(a.id)
        log.push(a.id)
        refresh()
      }
    }
    const foot=add(root,'footer')
    const undo=add(foot,'button','↶ Отменить')
    undo.disabled=!log.length
    undo.onclick=()=>{replay(log.slice(0,-1));refresh()}
    add(foot,'small','Ход '+log.length)
    add(foot,'button','Заново').onclick=()=>{replay([]);refresh()}
  }
  function refresh(){
    try{localStorage.setItem(key,JSON.stringify(log))}catch{}
    show()
  }
  document.addEventListener('keydown',e=>{
    if(!e.repeat&&/^[1-6]$/.test(e.key))root.querySelectorAll('nav button')[Number(e.key)-1]?.click()
  })
  globalThis.game={state:()=>({name,log:log.slice(),snapshot:game.snapshot(),view:game.view()})}
  show()
}
