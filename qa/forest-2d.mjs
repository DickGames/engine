// The adventure's bridge is on a chunk boundary. Edit an isolated copy.
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {nativeBinary} from '../tools/fixtures/mauri.mjs'
import {zones} from '../examples/lantern/zones.mjs'
import {createAdventure} from '../examples/lantern/model.mjs'
import {route} from '../examples/lantern/route.mjs'
import {createTerrain} from '../web/2d/terrain.mjs'
import {createRegions} from '../web/2d/regions.mjs'
import {createTrace} from '../web/2d/trace.mjs'
const bin=nativeBinary()
const root=await mkdtemp(join(tmpdir(),'mauri-forest-'))
const path='pine.tilemap.json',layer='forest'
const mapFile=join(root,path)
function call(args){
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'tile_map',arguments:{path,layer,...args}}}
  const result=JSON.parse(execFileSync(bin,['mcp',root],{input:JSON.stringify(request)+'\n',timeout:60000})).result
  assert.ok(!result.isError,result.content[0].text)
  return JSON.parse(result.content[0].text)
}
try{
  const game=createAdventure()
  for(const move of route(game.state(),18,5))game.step(move)
  assert.equal(game.state().zone,'pine')
  const data=Array.from(zones.pine.rows.join(''),ch=>Number('#~'.includes(ch)))
  await writeFile(mapFile,JSON.stringify({width:20,height:12,tileWidth:8,tileHeight:8,tiles:{0:{cost:1},1:{solid:true}},layers:[{name:layer,data}]}))
  const terrain=createTerrain(20,12,data,{chunkSize:10})
  const from=102,to=112,bridge=109
  const before=call({op:'path',from,to})
  assert.ok(before.cells.includes(bridge))
  const oldMask=terrain.mask(10,5)
  const trace=createTrace()
  const gate=Promise.withResolvers()
  const releases=[]
  let delay=true
  const regions=createRegions({
    async load(x,y){
      const chunk=JSON.parse(await readFile(mapFile)).layers[0].data
      const bytes=Uint8Array.from(chunk.filter((_,i)=>Math.floor(i%20/10)===x&&Math.floor(i/200)===y))
      const free=trace.allocate('chunk-'+x,bytes.length)
      if(delay){delay=false;gate.resolve();await unblock.promise}
      return {x,bytes,free}
    },
    release(resource){releases.push(resource.x);resource.free()}
  })
  const unblock=Promise.withResolvers()
  const pending=regions.focus(0,0,0)
  await gate.promise
  const undo=call({op:'edit',index:bridge,value:1,expectedRevision:before.revision})
  terrain.set(9,5,1)
  assert.notEqual(terrain.mask(10,5),oldMask)
  assert.deepEqual(terrain.takeDirty(),[0,1])
  await regions.focus(1,0,0)
  unblock.resolve()
  await pending
  assert.equal(regions.get(0,0),undefined)
  assert.ok(releases.includes(0))
  assert.deepEqual(call({op:'path',from,to}).cells,[])
  const save=JSON.stringify({game:game.save(),mapRevision:undo.revision})
  const snap=async()=>{
    call({op:'snapshot',out:'preview.png'})
    return readFile(join(root,'preview.png'))
  }
  const closed=await snap()
  await regions.focus(0,0,0)
  assert.equal(regions.get(0,0).bytes[59],1)
  const restored=JSON.parse(save)
  assert.equal(restored.mapRevision,call({op:'inspect'}).revision)
  assert.deepEqual(createAdventure(restored.game).state(),game.state())
  assert.deepEqual(await snap(),closed)
  call(undo)
  assert.deepEqual(call({op:'path',from,to}),before)
  assert.notDeepEqual(await snap(),closed)
  regions.dispose()
  assert.deepEqual(Object.keys(trace.owners()),[])
  console.log('Pine bridge: seam, cancellation, changed route, reload, map PNG, undo, resource release OK')
}finally{await rm(root,{recursive:true,force:true})}
