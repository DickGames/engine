// Offline comparison of the exact cold HTTP bodies, including audio worklets.
// Keep PNGs unchanged as in serveRoots. No latency is inferred from these sizes.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {basename,join} from 'node:path'
import {createHash} from 'node:crypto'
import {gzipSync,brotliCompressSync,constants} from 'node:zlib'
const [sdk,pc,godot,out]=process.argv.slice(2)
const {samples,hashes}=JSON.parse(await readFile(join(out,'runs.json')))
const roots={sdk,pc,godot,test:import.meta.dirname,model:join(out,'model')}
const builds=[]
for(const name of ['engine','pc','godot']){
 const cold=samples.filter(s=>s.name===name&&s.cache==='cold')
 const bodies=s=>s.requests.filter(r=>r.status===200).map(r=>[r.path.split('?')[0],r.bodyBytes]).sort()
 const requests=bodies(cold[0])
 for(const sample of cold)assert.deepEqual(bodies(sample),requests)
 const files=[]
 for(const [path,gzip] of requests){
   const [,root,file]=path.split('/')
   assert.match(path,/^\/[a-z]+\/[a-z0-9_.-]*$/i)
   const data=await readFile(join(roots[root],file||'index.html'))
   const sha256=createHash('sha256').update(data).digest('hex')
   const key=root==='model'?'door':root==='test'&&!file?'index.html':basename(path)
   if(hashes[key])assert.equal(sha256,hashes[key],path)
   const png=path.endsWith('.png')
   assert.equal(png?data.length:gzipSync(data,{level:6}).length,gzip,path)
   const br=png?data.length:brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:11}}).length
   files.push({path,sha256,raw:data.length,gzip,br})
 }
 const sum=k=>files.reduce((n,f)=>n+f[k],0)
 builds.push({name,gzip:sum('gzip'),br:sum('br'),files})
}
console.log(JSON.stringify({node:process.version,gzipLevel:6,brotliQuality:11,builds},null,2))
