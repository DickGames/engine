import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {brotliCompress,constants} from 'node:zlib'
import {promisify} from 'node:util'
import {projectPath,exists} from './files.mjs'

const compress=promisify(brotliCompress)
const digest=data=>createHash('sha256').update(data).digest('hex')
const quality=11

// Run only inside the unpublished export stage. Keep ordinary files for hosts
// without content negotiation. Never replace an existing project asset.
export async function precompress(stage,report){
  const totals={viewer:0,game:0,player:0,total:0}
  for(const file of report.files){
    const source=await readFile(await projectPath(stage,file.path))
    const packed=await compress(source,{params:{[constants.BROTLI_PARAM_QUALITY]:quality}})
    const size=Math.min(source.length,packed.length)
    if(size<source.length){
      await writeFile(await projectPath(stage,file.path+'.br'),packed,{flag:'wx'})
      file.br={bytes:size,original:digest(source),encoded:digest(packed)}
    }
    totals[file.group]+=size
    totals.total+=size
  }
  report.brotliQuality=quality
  report.brotliBytes=totals
  return totals
}

function preference(header){
  const weights=new Map()
  for(const item of (header||'').toLowerCase().split(',')){
    const [coding,...params]=item.trim().split(';')
    const match=params.join(';').trim().match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/)
    weights.set(coding.trim(),params.length?Number(match?.[1]??0):1)
  }
  const br=weights.get('br')??weights.get('*')??0
  const plain=weights.get('identity')??(weights.get('*')===0?0:undefined)
  return {br:br>0&&br>=(plain??0),plain:plain!==0}
}

// A preview can outlive a rebuild or a manual edit. Verify both files against
// the same report before using a sidecar. Missing or stale variants fall back.
export async function representation(root,name,path,header){
  const pref=preference(header)
  if(pref.br&&/\.(wasm|m?js|html)$/.test(name)){
    try{
      const packed=await projectPath(root,name+'.br')
      if(await exists(packed)){
        const report=JSON.parse(await readFile(await projectPath(root,'web-size.json'),'utf8'))
        const br=report.files.find(f=>f.path===name)?.br
        if(br&&br.original===digest(await readFile(path))){
          const body=await readFile(packed)
          if(body.length===br.bytes&&digest(body)===br.encoded)return {body,encoding:'br'}
        }
      }
    }catch{
      // The optional representation is unavailable, including unsafe paths.
    }
  }
  return pref.plain?{}:null
}
