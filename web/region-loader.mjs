// Adapter for content-addressed script bundles. The host supplies decoding,
// transport URL and the four operations of its Paging bridge.
export function regionLoader({regions, url, decode, next, install, retry, timeout=60000}) {
  const pending=new Map(), loaded=new Set(), failed=new Set(), ready=[]
  function clear(id){
    const p=pending.get(id)
    if(!p)return
    clearTimeout(p.timer)
    p.script.remove()
    pending.delete(id)
  }
  function fail(id,p){
    if(pending.get(id)!==p)return
    clear(id)
    failed.add(id)
    retry(id)
  }
  async function receive(hash,data){
    const script=document.currentScript
    const id=Number(script?.dataset.region),p=pending.get(id)
    if(!p||script!==p.script)return
    if(regions[id].sha!==hash){fail(id,p);return}
    try{
      const bytes=await decode(data)
      if(pending.get(id)===p)ready.push({id,p,bytes})
    }catch{fail(id,p)}
  }
  function pump(){
    // Limit synchronous GPU uploads. Discard cancelled work even if the same
    // region was requested again while its previous payload was decoding.
    while(ready.length){
      const {id,p,bytes}=ready.shift()
      if(pending.get(id)!==p)continue
      clear(id)
      if(install(id,bytes)){loaded.add(id);failed.delete(id)}
      else failed.add(id) // install already notified Paging
      break
    }
    for(let op=next();op;op=next()){
      const id=Math.abs(op)-1
      if(op<0){clear(id);loaded.delete(id);failed.delete(id);continue}
      const script=document.createElement('script'),p={script}
      pending.set(id,p)
      script.dataset.region=String(id)
      script.src=url(regions[id])
      script.onerror=()=>fail(id,p)
      p.timer=setTimeout(()=>fail(id,p),timeout)
      document.head.append(script)
    }
  }
  return {pending,loaded,failed,pump,receive}
}
