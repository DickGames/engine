import {createRequire} from 'node:module'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {gzipSync,brotliCompressSync} from 'node:zlib'
const {build}=createRequire(new URL('../../tools/package.json',import.meta.url))('esbuild')
if(!process.argv[2])throw Error('Expected output directory')
const out=resolve(process.argv[2])
const {outputFiles,metafile}=await build({
  absWorkingDir:fileURLToPath(new URL('.',import.meta.url)),
  entryPoints:['main.mjs'],write:false,minify:true,bundle:true,metafile:true,target:'es2020'
})
const inputs=Object.keys(metafile.inputs)
if(inputs.some(p=>/webgpu|webgl|gpu-frame|gl-frame|worker|wasm|node_modules|multiplayer/.test(p)))throw Error('Unexpected dependency')
const template=await readFile(new URL('./index.html',import.meta.url),'utf8')
const html=template.replace('<script type="module" src="./main.mjs"></script>',()=>'<script>'+outputFiles[0].text+'</script>')
const report={inputs,raw:Buffer.byteLength(html),gzip:gzipSync(html).length,brotli:brotliCompressSync(html).length}
await mkdir(out,{recursive:true})
await writeFile(join(out,'index.html'),html,{flag:'wx'})
await writeFile(join(out,'report.json'),JSON.stringify(report,null,2),{flag:'wx'})
console.log(report)
