import {build} from 'esbuild'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
const here=fileURLToPath(new URL('../examples/starters/',import.meta.url))
export const genres={
  motion:['platformer','racing','cards','puzzle'],
  tactics:['tactical','rts','defense','board'],
  life:['rpg','tycoon','city','roguelike']
}
export async function createStarter(name,dest){
  const family=Object.keys(genres).find(k=>genres[k].includes(name))
  if(!family)throw Error('Unknown starter '+name)
  const template=await readFile(join(here,'page.html'),'utf8')
  const src="import {mount} from './shell.mjs'\nimport {"+name+"} from './"+family+".mjs'\nmount('"+name+"',"+name+")\n"
  const compiled=await build({stdin:{contents:src,resolveDir:here},bundle:true,write:false,format:'esm',target:'es2022'})
  await mkdir(dest,{recursive:false})
  const put=(file,data)=>writeFile(join(dest,file),data,{flag:'wx'})
  for(const file of [family+'.mjs','shell.mjs'])await put(file,await readFile(join(here,file)))
  await put('main.mjs',src)
  await put('source.html',template)
  await put('index.html',template.replace('<script type="module" src="./main.mjs"></script>',()=>'<script type="module">'+compiled.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')+'</script>'))
}
export async function starter(root,{name,out}={}){
  if(name===undefined && out===undefined)return {genres}
  const {projectPath}=await import('./files.mjs')
  const dest=await projectPath(root,out)
  await createStarter(name,dest)
  return {name,out,entry:'index.html',source:'main.mjs'}
}
