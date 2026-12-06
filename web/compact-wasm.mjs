// Optional post-link pass. Avoid enabling proposals absent from the browser target.
import {mkdtemp,readFile,rename,rm} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {run} from '../tools/files.mjs'

const flags=[
  '--enable-bulk-memory','--enable-sign-ext','--enable-mutable-globals',
  '--enable-nontrapping-float-to-int','--enable-reference-types','--enable-multivalue',
  '--duplicate-function-elimination','--merge-similar-functions',
  '--optimize-instructions','--duplicate-function-elimination'
]
function surface(bytes){
  const module=new WebAssembly.Module(bytes)
  return JSON.stringify([WebAssembly.Module.imports(module),WebAssembly.Module.exports(module)])
}
export function smallerCompatible(original,candidate){
  if(surface(original)!==surface(candidate))throw Error('Changed WebAssembly imports or exports')
  return candidate.length<original.length&&gzipSync(candidate).length<=gzipSync(original).length
}
export async function compactViewer(path,env=process.env){
  const dir=await mkdtemp(join(dirname(path),'.compact-'))
  try{
    const output=join(dir,'candidate.wasm')
    const tool=env.WASM_OPT||'wasm-opt'
    const version=(await run(tool,['--version'],{env,quiet:true})).trim()
    await run(tool,[...flags,path,'-o',output],{env})
    const original=await readFile(path),candidate=await readFile(output)
    const accepted=smallerCompatible(original,candidate)
    if(accepted)await rename(output,path)
    return {version,accepted,original:original.length,candidate:candidate.length}
  }finally{
    await rm(dir,{recursive:true,force:true})
  }
}
