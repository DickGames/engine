import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'
import {readFileSync as read, writeFileSync as write, mkdirSync} from 'node:fs'
import {gzipSync,brotliCompressSync} from 'node:zlib'
import {createHash} from 'node:crypto'

const replay=process.argv.includes('--replay')
mkdirSync('dist/rust',{recursive:true})
const wasm='dist/rust/rules.wasm'
execFileSync('rustup',['run','stable','rustc','rules.rs','--edition=2021','--crate-type=cdylib',
  '--target=wasm32-unknown-unknown','-Copt-level=3','-Clto','-Cpanic=abort','-Cstrip=symbols','-o',wasm])
const sizes={}
for(const variant of ['js','rust','phaser','phaser43']){
  const {outputFiles,metafile}=await build({entryPoints:['main.mjs'],bundle:true,minify:true,metafile:true,
    target:'es2020',format:'iife',write:false,legalComments:'eof',define:{
      global:'globalThis',VARIANT:JSON.stringify(variant),WASM:JSON.stringify(variant==='rust'?read(wasm).toString('base64'):'')
    },plugins:[...(replay?[{name:'record',setup(b){
      b.onLoad({filter:/main\.mjs$/},({path})=>({
        contents:"import {attachRecorder} from './record.mjs'\n"+read(path,'utf8')
          .replace('  window.tide={','  attachRecorder(frame,list,draw)\n  window.tide={')
      }))
    }}]:[]),...(variant==='phaser43'?[{
      name:'phaser-canvas',
      setup(b){
        // Same compile-time switches as Phaser's webpack DefinePlugin.
        b.onLoad({filter:/phaser43\/src\/.*\.js$/},({path})=>({
          contents:read(path,'utf8').replace(/typeof (CANVAS_RENDERER|WEBGL_RENDERER|WEBGL_DEBUG|FEATURE_SOUND)\b/g,
            (_,key)=>String(key==='CANVAS_RENDERER'))
        }))
      }
    }]:[])],alias:{...(variant==='phaser43'?{phaser:'./node_modules/phaser43/src/phaser-no-3d.js'}:{}),'@draw':variant.startsWith('phaser')?'./phaser.mjs':'./canvas.mjs',
      '@model':variant==='rust'?'./wasm.mjs':'./model.mjs'}})
  const code=outputFiles[0].text+(variant.startsWith('phaser')?'\n/*'+read('node_modules/'+variant+'/LICENSE.md','utf8')+'*/':'')
  const html=Buffer.from(read('index.html','utf8').replace('/*APP*/',()=>code.replace(/<\/script/gi,'<\\/script')))
  if(replay){write('dist/'+variant+'-replay.html',html);continue}
  mkdirSync('dist/'+variant,{recursive:true})
  write('dist/'+variant+'/index.html',html)
  sizes[variant]={bytes:html.length,gzip:gzipSync(html,{level:6}).length,br:brotliCompressSync(html).length,
    wasm:variant==='rust'?read(wasm).length:0,sha256:createHash('sha256').update(html).digest('hex')}
  write('dist/'+variant+'.meta.json',JSON.stringify(metafile))
}
if(!replay)write('dist/sizes.json',JSON.stringify(sizes,null,2))
console.table(sizes)
