import {readFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {projectPath,exists} from './files.mjs'

// Measure executable code separately from scene data and retained district archives.
export async function webSize(root,stage){
  const config=await projectPath(root,'web-budget.json')
  const limits=await exists(config)?JSON.parse(await readFile(config,'utf8')):{}
  if(!limits || typeof limits!=='object'||Array.isArray(limits))throw Error('web-budget.json must be an object')
  const gzipBytes={viewer:0,game:0,player:0,total:0}
  for(const [key,value] of Object.entries(limits)){
    if(!Object.hasOwn(gzipBytes,key)||!Number.isSafeInteger(value)||value<0)
      throw Error('Invalid web-budget.json limit '+key+' (expected viewer, game, player or total in bytes)')
  }
  const files=[]
  const names=['game_viewer.js','game_viewer_bg.wasm','game.js','game_bg.wasm']
  for(const entry of await readdir(stage,{withFileTypes:true}))
    if(entry.isFile()&&/\.(m?js|html)$/.test(entry.name)&&!names.includes(entry.name))names.push(entry.name)
  for(const name of await readdir(join(stage,'msgpack'),{recursive:true}))
    if(/\.m?js$/.test(name))names.push('msgpack/'+name)
  for(const path of names.sort()){
    const group=/^game_viewer[._]/.test(path)?'viewer':/^game[._]/.test(path)?'game':'player'
    const data=await readFile(join(stage,path))
    const gzip=gzipSync(data,{level:6}).length
    files.push({path,group,bytes:data.length,gzip})
    gzipBytes[group]+=gzip
    gzipBytes.total+=gzip
  }
  files.sort((a,b)=>b.gzip-a.gzip)
  const failures=Object.entries(limits).filter(([k,n])=>gzipBytes[k]>n)
  if(failures.length)throw Error('Web gzip budget exceeded: '+failures.map(([k,n])=>{
    const largest=files.find(f=>k==='total'||k===f.group)
    return k+' '+gzipBytes[k]+' > '+n+' (largest '+largest.path+', '+largest.gzip+')'
  }).join(', '))
  return {version:1,gzipLevel:6,gzipBytes,limits,files}
}
