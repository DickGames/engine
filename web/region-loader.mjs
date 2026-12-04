// Adapter for content-addressed script bundles. The host supplies decoding,
// transport URL and the four operations of its Paging bridge.
export function regionLoader({regions, url, decode, load, claim, needsUpdate, next, install, retry, preview, installPreview, timeout=60000}) {
  const pending=new Map(), loaded=new Set(), failed=new Set(), ready=[]
  const previews=new Set(), unavailable=new Set()
  function clear(id){
    const p=pending.get(id)
    if(!p)return
    clearTimeout(p.timer)
    p.script?.remove()
    p.controller?.abort()
    pending.delete(id)
  }
  function fail(id,p){
    if(pending.get(id)!==p)return
    clear(id)
    if(p.preview)unavailable.add(id) // retry using the full asset
    failed.add(id)
    retry(id)
  }
  async function receive(hash,data){
    const script=document.currentScript
    const id=Number(script?.dataset.region),p=pending.get(id)
    if(!p||script!==p.script)return
    if(p.asset.sha!==hash){fail(id,p);return}
    try{
      const bytes=await decode(data)
      if(pending.get(id)===p)ready.push({id,p,bytes})
    }catch{fail(id,p)}
  }
  function pump(){
    // Limit synchronous GPU uploads. Discard cancelled work even if the same
    // region was requested again while its previous payload was decoding.
    while(ready.length){
      const {id,p,bytes}=ready[0]
      if(pending.get(id)!==p){ready.shift();continue}
      if(claim&&!claim())break
      ready.shift()
      clear(id)
      const ok=p.preview?installPreview(id,bytes):install(id,bytes)
      if(ok){
        if(p.preview)previews.add(id)
        else previews.delete(id)
        loaded.add(id);failed.delete(id)
      }else{
        if(p.preview)unavailable.add(id)
        failed.add(id) // install already notified Paging
      }
      break
    }
    // Installs can invalidate a settled plan. Always drain the ready queue first.
    if(needsUpdate && !needsUpdate())return
    for(let op=next();op;op=next()){
      const id=Math.abs(op)-1
      if(op<0){clear(id);previews.delete(id);loaded.delete(id);failed.delete(id);continue}
      const coarse=regions[id].coarse&&!unavailable.has(id)&&preview?.(id)
      const asset=coarse?regions[id].coarse:regions[id]
      const p={asset,preview:coarse}
      pending.set(id,p)
      p.timer=setTimeout(()=>fail(id,p),timeout)
      if(load && asset.url){
        p.controller=new AbortController()
        Promise.resolve().then(()=>load(asset,p.controller.signal)).then(bytes=>{
          if(pending.get(id)===p)ready.push({id,p,bytes})
        },()=>fail(id,p))
        continue
      }
      const script=p.script=document.createElement('script')
      script.dataset.region=String(id)
      script.src=url(asset)
      script.onerror=()=>fail(id,p)
      document.head.append(script)
    }
  }
  return {pending,loaded,failed,previews,pump,receive}
}
