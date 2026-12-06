// Fixed public fixture only. Retain the complete rig and vertex buffers in
// both files to isolate the overhead of independent skinned submissions.
export function splitSurveyor(glb){
 const jsonEnd=20+glb.readUInt32LE(12)
 const doc=JSON.parse(glb.subarray(20,jsonEnd))
 const bin=glb.subarray(jsonEnd+8)
 const primitive=doc.meshes[0].primitives[0]
 const pos=doc.accessors[primitive.attributes.POSITION],idx=doc.accessors[primitive.indices]
 const pv=doc.bufferViews[pos.bufferView],iv=doc.bufferViews[idx.bufferView]
 if(pos.componentType!==5126||idx.componentType!==5123||iv.byteStride||idx.count%3)
   throw Error('Unexpected Surveyor layout')
 const start=(iv.byteOffset||0)+(idx.byteOffset||0)
 const height=i=>bin.readFloatLE((pv.byteOffset||0)+(pos.byteOffset||0)+i*(pv.byteStride||12)+4)
 const groups=[[],[]]
 for(let i=0;i<idx.count;i+=3){
   const triangle=[0,1,2].map(j=>bin.readUInt16LE(start+2*(i+j)))
   groups[Number(triangle.reduce((s,v)=>s+height(v),0)/3>=.58)].push(...triangle)
 }
 return groups.map(indices=>{
   if(!indices.length)throw Error('Empty Surveyor part')
   const data=Buffer.from(bin)
   indices.forEach((v,i)=>data.writeUInt16LE(v,start+2*i))
   idx.count=indices.length
   idx.min=[Math.min(...indices)]
   idx.max=[Math.max(...indices)]
   const text=Buffer.from(JSON.stringify(doc))
   const json=Buffer.concat([text,Buffer.alloc((4-text.length%4)%4,32)])
   const header=Buffer.from(glb.subarray(0,20))
   header.writeUInt32LE(28+json.length+data.length,8)
   header.writeUInt32LE(json.length,12)
   return Buffer.concat([header,json,glb.subarray(jsonEnd,jsonEnd+8),data])
 })
}
