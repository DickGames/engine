import {lstat,mkdir,readFile,writeFile} from 'node:fs/promises'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {projectPath} from './files.mjs'
import {webSize} from './web-size.mjs'

// Standalone browser ES modules with no local imports. Extend only after
// confirming a candidate stays self-contained and free of viewer/WASM coupling.
export const LIBRARY_MODULES=Object.freeze([
  'frame-pacing',
  'scene-input',
  'adaptive-profile',
  'point-route',
  '2d/commands',
  '2d/canvas',
  '2d/board',
  '2d/webgl2',
  '2d/webgpu',
])

const ALLOWED=new Set(LIBRARY_MODULES)

function moduleFile(name){
  if(typeof name!=='string'||!ALLOWED.has(name))
    throw Error('Unknown library module '+name+' (expected '+LIBRARY_MODULES.join(', ')+')')
  return name+'.mjs'
}

async function ensureNestedDirs(root,relativeFile){
  const parts=relativeFile.split('/')
  if(parts.length<2)return
  let part=root
  for(const segment of parts.slice(0,-1)){
    part=join(part,segment)
    try{
      const st=await lstat(part)
      if(st.isSymbolicLink())throw Error('Symlinks are unsupported')
      if(!st.isDirectory())throw Error('Expected an output directory')
    }catch(e){
      if(e.code!=='ENOENT')throw e
      await mkdir(part)
    }
  }
}

async function outputRoot(dir){
  if(typeof dir!=='string'||!dir||dir.includes('\0'))
    throw Error('Expected an explicit output directory')
  const abs=resolve(dir)
  let part=abs
  const missing=[]
  for(;;){
    try{
      const st=await lstat(part)
      if(st.isSymbolicLink())throw Error('Symlinks are unsupported')
      if(!st.isDirectory())throw Error('Expected an output directory')
      break
    }catch(e){
      if(e.code!=='ENOENT')throw e
      missing.push(part)
      const parent=dirname(part)
      if(parent===part)throw Error('Expected an output directory')
      part=parent
    }
  }
  for(const path of missing.reverse())await mkdir(path)
  return abs
}

async function writeNew(path,data){
  try{
    await writeFile(path,data,{flag:'wx'})
  }catch(e){
    if(e.code==='EEXIST')throw Error('Refusing to overwrite existing file '+path)
    throw e
  }
}

async function assertAbsent(path){
  try{
    await lstat(path)
  }catch(e){
    if(e.code==='ENOENT')return
    throw e
  }
  throw Error('Refusing to overwrite existing file '+path)
}

// Copy chosen allowlisted modules into an explicit directory. Never deletes or
// replaces user files. All current allowlisted modules are self-contained.
export async function webLibrary(output,names){
  if(!Array.isArray(names)||!names.length)
    throw Error('Expected one or more library module names')
  const seen=new Set()
  const files=[]
  for(const name of names){
    const file=moduleFile(name)
    if(seen.has(file))throw Error('Duplicate library module '+name)
    seen.add(file)
    files.push(file)
  }
  const root=await outputRoot(output)
  const jobs=[]
  for(const file of files){
    const source=fileURLToPath(new URL('../web/'+file,import.meta.url))
    if((await lstat(source)).isSymbolicLink())
      throw Error('Symlinks are unsupported: '+file)
    await ensureNestedDirs(root,file)
    const dest=await projectPath(root,file)
    jobs.push({file,source,dest})
  }
  // Validate parent segments before probing destinations so a nested path whose
  // parent is a file yields "Expected an output directory" instead of ENOTDIR.
  for(const {dest} of jobs)await assertAbsent(dest)
  const staged=[]
  for(const {file,source,dest} of jobs){
    await writeNew(dest,await readFile(source))
    staged.push(file)
  }
  return {version:1,output:root,files:staged}
}

async function main(argv){
  const [output,...names]=argv
  if(!output||!names.length)
    throw Error('Usage: node tools/web-library.mjs <output-dir> <module> [module...]')
  const staged=await webLibrary(output,names)
  const report=await webSize(staged.output,staged.output,{mode:'library'})
  process.stdout.write(JSON.stringify({...report,staged},null,2)+'\n')
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main(process.argv.slice(2)).catch(error=>{
    console.error(error.message||error)
    process.exitCode=1
  })
}
