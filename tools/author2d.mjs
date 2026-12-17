import {realpath,mkdir,readFile,readdir,writeFile} from 'node:fs/promises'
import {extname,join} from 'node:path'
import {webLibrary} from './web-library.mjs'
import {readProject,validateProject} from './project2d.mjs'
import {projectPath} from './files.mjs'
import {indexContent} from './content2d.mjs'
import {editScene2d} from './edit2d.mjs'
import {runTwo} from './two.mjs'
import {expandScene} from '../web/2d/scene-doc.mjs'

const backends={canvas:['paint','createPaint'],webgl2:['gl-frame','createGLFrame'],webgpu:['gpu-frame','createGPUFrame']}
const mime={'.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.ogg':'audio/ogg','.wav':'audio/wav','.json':'application/json'}
const mainTemplate=new URL('./mauri/templates/main.mjs.in',import.meta.url)
async function create(root,{id='harbor',title='Harbor',width=320,height=180,renderer='canvas',language='js'}) {
  if(!['js','ts'].includes(language))throw Error('Expected js or ts')
  const entry=language==='ts'?'main.ts':'main.mjs'
  const doc=validateProject({version:1,id,title,width,height,renderer,entry,start:'level',scenes:{level:'level.scene.json'},assets:{}})
  await mkdir(root,{recursive:true})
  if((await readdir(root)).length)throw Error('Create requires an empty project directory')
  const scene={version:1,prefabs:{marker:{width:16,height:16,components:{sprite:{}}}},
    nodes:[{id:'beacon',prefab:'marker',x:32,y:32,tags:['goal']}]}
  const files={'project.2d.json':doc,'level.scene.json':scene}
  for(const [name,obj] of Object.entries(files))
    await writeFile(join(root,name),JSON.stringify(obj,null,2)+'\n',{flag:'wx'})
  const [file,backend]=backends[renderer]
  await webLibrary(join(root,'sdk'),['2d/frame','2d/scene','2d/instance','2d/'+file],{types:language==='ts'})
  const pages=language==='ts'?'[atlas] as (HTMLCanvasElement|HTMLImageElement)[]':'[atlas]'
  const src=(await readFile(mainTemplate,'utf8'))
    .replaceAll('__BACKEND__',backend)
    .replaceAll('__FILE__',file)
    .replaceAll('__PAGES__',pages)
  await writeFile(join(root,entry),src,{flag:'wx'})
  return doc
}

export async function author2d(root,args={}) {
  if(args.op==='create')return create(root,args)
  root=await realpath(root)
  if(args.op==='batch'){
    const result=await (await import('./batch2d.mjs')).batchEdit2d(root,args)
    if(result.undo)result.undo.op='batch'
    return result
  }
  if(args.op==='registry'){
    return (await import('./registry2d.mjs')).registry2d(root,{op:args.action,packages:args.packages})
  }
  const doc=await readProject(root)
  if(['inspect','apply','undo'].includes(args.op)){
    const id=args.scene??doc.start
    if(!Object.hasOwn(doc.scenes,id))throw Error('Unknown scene '+id)
    const result=await editScene2d(root,doc.scenes[id],args)
    if(result.undo)result.undo.scene=id
    return result
  }
  if(!['validate','import','build','snapshot','run'].includes(args.op))throw Error('Unknown project operation')
  if(args.textureFormat!==undefined&&!['webp','png'].includes(args.textureFormat))
    throw Error('Unsupported textureFormat')
  const scenes={},assets={}
  for(const [id,path] of Object.entries(doc.scenes)){
    try{scenes[id]=expandScene(JSON.parse(await readFile(await projectPath(root,path),'utf8')))}
    catch(e){throw Error(path+': '+e.message)}
  }
  const index=await indexContent(root,doc,{write:args.op==='import'})
  if(args.op==='import'||args.op==='validate')return {project:doc,index}
  const imports=['project.2d.json',...Object.values(doc.scenes)]
  for(const [id,meta] of Object.entries(index.assets)) {
    if(!meta.usedBy.length)continue
    let bytes=await readFile(await projectPath(root,meta.path))
    let type=mime[extname(meta.path).toLowerCase()]??'application/octet-stream'
    if(args.textureFormat&&type.startsWith('image/')){
      const {compressTexture}=await import('./texture2d.mjs')
      const result=await compressTexture(bytes,{format:args.textureFormat,lossless:true})
      bytes=result.data
      type=result.mime
    }
    assets[id]='data:'+type+';base64,'+bytes.toString('base64')
    imports.push(meta.path)
  }
  const {op,actions,out='dist'}=args
  if(!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(out))throw Error('Invalid project output directory')
  if([...imports,doc.entry,...Object.values(doc.assets)].some(f=>f===out||f.startsWith(out+'/')))throw Error('Output overlaps project inputs')
  return runTwo(root,{entry:doc.entry,op,actions,out},{...doc,scenes,assets,imports})
}
