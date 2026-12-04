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

// Select repeated local-space triangle meshes before a world-space merge.
// Pass records {id, geometry:{position, normal, index?}, x, z, ...}. IDs and
// geometries are object handles. Positions/normals are flat triples. Supply
// other per-vertex attributes as extra arrays in geometry.attributes to keep
// differently painted or UV-mapped templates separate. Placement data stays
// on each record. The result maps IDs to {source, placement}, with a shared
// source record for identical geometry across files and cells.
export function repeatedModels(records,{cellSize=10,minCopies=4,minTriangles=8,minCellTriangles=200}={}){
  const known=new WeakMap(),shapes=new Map(),selected=new WeakMap()
  for(const placement of records){
    const {geometry:g,x,z}=placement
    let shape=known.get(g)
    if(!shape){
      const count=g.index?.length??g.position.length/3
      if(count<3*minTriangles)continue
      if(count%3||g.position.length%3||g.normal.length!==g.position.length)
        throw Error('Expected local triangles with one normal per position')
      const key=[g.position,g.normal,g.index??[],...(g.attributes??[])].map(a=>a.join(',')).join('|')
      shape=shapes.get(key)
      if(!shape){
        shape={source:placement,cells:new Map(),copies:0,triangles:count/3}
        shapes.set(key,shape)
      }
      known.set(g,shape)
    }
    const cell=partition(x,z,cellSize),key=cell.x+','+cell.z
    if(!shape.cells.has(key))shape.cells.set(key,[])
    shape.cells.get(key).push(placement)
    shape.copies++
  }
  for(const shape of shapes.values())if(shape.copies>=minCopies){
    for(const group of shape.cells.values()){
      // Tiny groups stay in the local batch to avoid extra draw calls.
      if(group.length*shape.triangles<minCellTriangles)continue
      for(const placement of group)selected.set(placement.id,{source:shape.source,placement})
    }
  }
  return selected
}
