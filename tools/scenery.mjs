// Offline spatial partitioning for engine_embedded::scenery. The caller owns
// materials, topology classification, serialization and the meshoptimizer instance.
export function partition(x,z,cellSize=10,cellsPerRegion=2){
  if(!(cellSize>0)||!Number.isInteger(cellsPerRegion)||cellsPerRegion<1)throw Error('Invalid grid')
  x=Math.floor(x/cellSize);z=Math.floor(z/cellSize)
  const dx=Math.floor(x/cellsPerRegion),dz=Math.floor(z/cellsPerRegion),s=cellSize*cellsPerRegion
  return {x,z,key:dx+','+dz,bounds:[s*dx,s*dz,s*(dx+1),s*(dz+1)]}
}

// Only weld the proxy. Close meshes retain hard edges and material seams.
export function simplifyProxy(simplifier,P,I,size,ratio,error){
  if(I.length<90||size<=0)return I
  const weld=new Map(),ids=I.map(i=>{
    const k=[0,1,2].map(j=>Math.round(P[3*i+j]*10000)).join(',')
    if(!weld.has(k))weld.set(k,i)
    return weld.get(k)
  })
  const [idx]=simplifier.simplify(Uint32Array.from(ids),Float32Array.from(P),3,
    3*Math.max(1,Math.ceil(I.length*ratio/3)),Math.min(.25,error/size))
  return idx.length&&idx.length<I.length?idx:I
}

// The resident silhouette must remain useful while a request is in flight.
// Identical geometry at all distances is stored once. A region may contain
// detail alone, or detail plus an intermediate replacement for the silhouette.
export function emitTiers(add,detail,middle,coarse){
  if(coarse && !middle)throw Error('A silhouette requires an intermediate representation')
  if(detail===middle&&middle===coarse){add('permanent',detail);return}
  add('detail',detail)
  if(middle)add('intermediate',middle)
  if(coarse)add('silhouette',coarse)
}
