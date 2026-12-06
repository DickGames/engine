// Deterministic glTF 2 fixture. One rigid panel with a window and a brass pull.
// The final second holds the open pose so sampling t=1 never wraps.
import {writeFileSync} from 'node:fs'
const pos=[],normal=[],color=[]
function box(center,size,tint){
 for(let a=0;a<3;a++)for(const sign of [-1,1]){
  const b=(a+1)%3,c=(a+2)%3
  for(const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]){
   const p=[],n=[0,0,0]
   p[a]=n[a]=sign;p[b]=u*sign;p[c]=v
   pos.push(...p.map((x,i)=>center[i]+x*size[i]/2))
   normal.push(...n);color.push(...tint)
  }
 }
}
const teal=[.025,.33,.31]
for(const x of [-.9,.9])box([x,1.4,0],[.2,2.8,.1],teal)
box([0,.65,0],[1.6,1.3,.1],teal)
box([0,2.7,0],[1.6,.2,.1],teal)
box([-.86,1.26,.09],[.06,.43,.08],[1,.6,.06])
const chunks=[],bufferViews=[],accessors=[]
function floats(values,n){
 const packed=new Float32Array(values)
 const bytes=Buffer.from(packed.buffer)
 const rows=Array.from({length:n},(_,i)=>packed.filter((_,j)=>j%n===i))
 const bufferView=bufferViews.push({buffer:0,byteOffset:chunks.reduce((a,b)=>a+b.length,0),byteLength:bytes.length})-1
 chunks.push(bytes)
 return accessors.push({bufferView,componentType:5126,count:values.length/n,type:n===1?'SCALAR':'VEC3',min:rows.map(r=>Math.min(...r)),max:rows.map(r=>Math.max(...r))})-1
}
const attributes={POSITION:floats(pos,3),NORMAL:floats(normal,3),COLOR_0:floats(color,3)}
const input=floats([0,1,2],1),output=floats([0,0,0,2.1,0,0,2.1,0,0],3)
const bin=Buffer.concat(chunks)
const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{name:'Frame',children:[1]},{name:'Panel',mesh:0}],
 materials:[{pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:1}}],meshes:[{primitives:[{attributes,material:0}]}],animations:[{name:'Slide',samplers:[{input,output}],channels:[{sampler:0,target:{node:1,path:'translation'}}]}],
 buffers:[{byteLength:bin.length}],bufferViews,accessors}
let json=Buffer.from(JSON.stringify(doc))
json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)])
const words=(...xs)=>Buffer.from(new Uint32Array(xs).buffer)
writeFileSync(process.argv[2],Buffer.concat([words(0x46546c67,2,28+json.length+bin.length,json.length,0x4e4f534a),json,words(bin.length,0x004e4942),bin]))
