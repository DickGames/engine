// Playwright page.addInitScript(installPassCounters), before creating a context.
// For isolated benchmarks using a single WebGPU device and sequential submission.
// Set window.timing only for GPU samples. Read window.measure after outstanding
// map callbacks drain. Timestamps exclude copies, presentation and idle gaps.
// Start a fresh page between device runs. Never install in a shipping player.
module.exports=function installPassCounters(){
 window.measure={draws:0,write:0,bytes:0,dispatch:0,gpu:[],labels:{},times:{}}
 function wrap(proto,key,fn){const orig=proto?.[key];if(orig)proto[key]=function(...args){return fn.call(this,orig,args)}}
 for(const [proto,keys] of [[globalThis.WebGL2RenderingContext?.prototype,['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']],[globalThis.GPURenderPassEncoder?.prototype,['draw','drawIndexed','drawIndirect','drawIndexedIndirect']]])if(proto)for(const k of keys)wrap(proto,k,function(f,a){measure.draws++;return f.apply(this,a)})
 wrap(globalThis.WebGL2RenderingContext?.prototype,'bufferSubData',function(f,a){measure.write++;measure.bytes+=(a[4]||a[2].length||a[2].byteLength)*(a[2].BYTES_PER_ELEMENT||1);return f.apply(this,a)})
 if(!globalThis.GPUAdapter)return
 wrap(GPUQueue.prototype,'writeBuffer',function(f,a){measure.write++;measure.bytes+=(a[4]??a[2].length??a[2].byteLength)*(a[2].BYTES_PER_ELEMENT||1);return f.apply(this,a)})
 wrap(GPUComputePassEncoder.prototype,'dispatchWorkgroups',function(f,a){measure.dispatch++;return f.apply(this,a)})
 wrap(GPUAdapter.prototype,'requestDevice',async function(f,a){
  window.adapterName=this.info?.description
  if(!this.features.has('timestamp-query'))return f.apply(this,a)
  const device=await f.call(this,{...a[0],requiredFeatures:[...new Set([...(a[0]?.requiredFeatures||[]),'timestamp-query'])]})
  const pool=Array.from({length:8},()=>({q:device.createQuerySet({type:'timestamp',count:128}),r:device.createBuffer({size:1024,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC}),out:device.createBuffer({size:1024,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST}),names:[]}))
  let slot
  for(const k of ['beginRenderPass','beginComputePass'])wrap(GPUCommandEncoder.prototype,k,function(fn,args){
    if(!window.timing||args[0]?.timestampWrites)return fn.apply(this,args)
    slot??=pool.pop();if(!slot||slot.names.length>=64)return fn.apply(this,args)
    const i=slot.names.length*2;slot.names.push(args[0]?.label||k)
    return fn.call(this,{...args[0],timestampWrites:{querySet:slot.q,beginningOfPassWriteIndex:i,endOfPassWriteIndex:i+1}})
  })
  wrap(GPUQueue.prototype,'submit',function(fn,args){
    if(!slot)return fn.apply(this,args)
    const s=slot;slot=null;const m=measure
    const e=device.createCommandEncoder(),n=s.names.length*2
    e.resolveQuerySet(s.q,0,n,s.r,0);e.copyBufferToBuffer(s.r,0,s.out,0,n*8)
    fn.call(this,[...args[0],e.finish()])
    s.out.mapAsync(GPUMapMode.READ).then(()=>{
      const t=new BigUint64Array(s.out.getMappedRange());let total=0
      s.names.forEach((name,i)=>{let ms=Number(t[i*2+1]-t[i*2])/1e6;total+=ms;(m.labels[name]??=[]).push(ms)})
      m.gpu.push(total);s.out.unmap();s.names=[];pool.push(s)
    },()=>{s.names=[];pool.push(s)})
  })
  window.hasTimer=true
  return device
 })
}
