import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {run} from './files.mjs'
import {buildProject} from './project.mjs'
import {inspectRoute} from './route.mjs'
import {preview} from './preview.mjs'

const base=resolve(process.argv[2]),out=resolve(process.argv[3])
await mkdir(out,{recursive:true})
for(const name of ['wide','narrow']){
  const root=join(base,name)
  await run(process.execPath,[fileURLToPath(new URL('../qa/fixtures/detour/create.mjs',import.meta.url)),root,...(name==='narrow'?['--narrow']:[])])
  await buildProject(root)
  const steps=JSON.parse(await readFile(join(root,'route.json'),'utf8'))
  const session=await preview(root,{renderer:'webgl2'})
  try{
    const observations=[]
    const result=await inspectRoute(session,steps,async(index,png)=>{
      const file=name+'-'+index+'.png'
      await writeFile(join(out,file),png)
      return file
    },async point=>{
      const {frame}=await session.state()
      const position=id=>frame.entities.find(e=>e.id===id).position
      observations.push({...point,player:position('player'),gate:position('gate'),status:frame.hud.message,
        plans:frame.hud.score,...frame.hud.values})
    })
    const report={...result,steps,observations,environment:await session.environment()}
    await writeFile(join(out,name+'.json'),JSON.stringify(report,null,2)+'\n')
    assert.ok(result.passed,JSON.stringify({name,failure:result.failure,observations}))
  }finally{await session.stop()}
}
