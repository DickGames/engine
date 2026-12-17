import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
const {build}=createRequire(new URL('../../tools/package.json',import.meta.url))('esbuild')
const out=process.argv[2]
if(!out)throw Error('Expected output directory')
const here=fileURLToPath(new URL('.',import.meta.url))
const wasm=fileURLToPath(new URL('../../target/wasm32-unknown-unknown/release/mauri_physics2_web.wasm',import.meta.url))
const result=await build({entryPoints:[join(here,'main.mjs')],plugins:[{name:'physics',setup(b){
  b.onResolve({filter:/^\.\/physics\.wasm$/},()=>({path:wasm}))
}}],loader:{'.wasm':'binary'},write:false,bundle:true,format:'esm',minify:true,target:'es2022'})
const html=await readFile(join(here,'index.html'),'utf8')
await mkdir(out,{recursive:true})
await writeFile(join(out,'index.html'),html.replace('src="./main.mjs">',()=> '>'+result.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')))
