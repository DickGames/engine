import {lstat,readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

function webPath(name,ext){
  return fileURLToPath(new URL('../web/'+name+ext,import.meta.url))
}

function requireLibraryName(name){
  if(typeof name!=='string'||!/^(?:2d|gameplay)\/[a-z0-9-]+$/.test(name))
    throw Error('Expected a 2d or gameplay library module name')
  return name
}

async function readSiblingDeclaration(name){
  const path=webPath(name,'.d.mts')
  try{
    if((await lstat(path)).isSymbolicLink())throw Error('Symlinks are unsupported')
    return await readFile(path,'utf8')
  }catch(e){
    if(e.code==='ENOENT')return null
    throw e
  }
}

async function emitFromMjs(name){
  const path=webPath(name,'.mjs')
  try{
    if((await lstat(path)).isSymbolicLink())throw Error('Symlinks are unsupported')
  }catch(e){
    if(e.code==='ENOENT')throw Error('Unknown 2d module '+name)
    throw e
  }
  const ts=await import('typescript')
  let output=''
  const options={
    allowJs:true,
    declaration:true,
    emitDeclarationOnly:true,
    skipLibCheck:true,
    module:ts.ModuleKind.ESNext,
    target:ts.ScriptTarget.ESNext,
    moduleDetection:ts.ModuleDetectionKind.Force,
  }
  const host=ts.createCompilerHost(options)
  host.writeFile=(_fileName,text)=>{output=text}
  const program=ts.createProgram([path],options,host)
  const result=program.emit()
  const errors=[
    ...ts.getPreEmitDiagnostics(program),
    ...result.diagnostics,
  ].filter(d=>d.category===ts.DiagnosticCategory.Error)
  if(errors.length){
    const msg=ts.formatDiagnostics(errors,{
      getCanonicalFileName:f=>f,
      getCurrentDirectory:()=>'',
      getNewLine:()=>'\n',
    })
    throw Error('Declaration emit failed for '+name+': '+msg.trim())
  }
  if(!output)throw Error('Declaration emit produced no output for '+name)
  return output
}

/** @param {string} name Module id like `2d/frame` (no extension). */
export async function declarationFor(name){
  name=requireLibraryName(name)
  return await readSiblingDeclaration(name)??await emitFromMjs(name)
}
