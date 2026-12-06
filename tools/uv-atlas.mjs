// Clip in UV space before choosing a world sample. Even a narrow island
// missing every texel centre contributes a sample inside its surface.
const side=([x,y],[u,v],[a,b])=>(u-x)*(b-y)-(v-y)*(a-x);
function clip(poly,a,b){
 const out=[];
 for(let i=0;i<poly.length;i++){
  const p=poly[i],q=poly[(i+1)%poly.length],d=side(a,b,p),e=side(a,b,q);
  if(d>=0)out.push(p);
  if((d<0)!==(e<0))out.push(p.map((v,k)=>v+(q[k]-v)*d/(d-e)));
 }
 return out;
}
function intersect(poly,bounds){
 for(let i=0;i<bounds.length&&poly.length;i++)
  poly=clip(poly,bounds[i],bounds[(i+1)%bounds.length]);
 return poly;
}
function area(poly){
 let sum=0;
 for(let i=2;i<poly.length;i++)sum+=side(poly[0],poly[i-1],poly[i]);
 return Math.abs(sum)/2;
}
export function rasterAtlas(faces,n){
 if(!Number.isInteger(n)||n<1||n>2048)throw Error("Invalid UV atlas resolution");
 const cells=Array.from({length:n*n},()=>[]);
 for(const face of faces){
  if(face.uv?.length!==3||!face.uv.every(p=>p.length===2&&p.every(v=>Number.isFinite(v)&&v>=0&&v<=1)))
   throw Error("Expected TEXCOORD_1 triangle in [0,1]");
  const [a,b,c]=face.uv.map(p=>p.map(v=>v*n)),det=side(a,b,c);
  if(Math.abs(det)<1e-12)throw Error("Degenerate TEXCOORD_1 triangle");
  const tri=det>0?[a,b,c]:[a,c,b];
  for(let y=Math.floor(Math.min(a[1],b[1],c[1]));y<Math.max(a[1],b[1],c[1]);y++)
   for(let x=Math.floor(Math.min(a[0],b[0],c[0]));x<Math.max(a[0],b[0],c[0]);x++){
    const poly=intersect(tri,[[x,y],[x+1,y],[x+1,y+1],[x,y+1]]);
    const weight=area(poly);
    if(weight<1e-12)continue;
    const cell=cells[y*n+x];
    if(cell.some(old=>area(intersect(old.poly,tri))>1e-10))
     throw Error("Overlapping TEXCOORD_1 islands at "+x+","+y);
    // Area centroid is invariant to duplicate vertices introduced by clipping.
    const p=[0,0];
    for(let j=2;j<poly.length;j++){
     const [o,l,r]=[poly[0],poly[j-1],poly[j]];
     const fraction=Math.abs(side(o,l,r))/(6*weight);
     for(let k=0;k<2;k++)p[k]+=(o[k]+l[k]+r[k])*fraction;
    }
    const u=side(c,a,p)/det,v=side(a,b,p)/det;
    const position=face.a.map((t,k)=>t+u*face.u[k]+v*face.v[k]);
    cell.push({face,poly,weight,position,normal:face.n});
   }
 }
 if(!cells.some(c=>c.length))throw Error("Empty UV atlas");
 return cells;
}

// Average in linear light, then extend occupied edges by one texel for
// bilinear filtering. Never feed padded values back into the same pass.
export function shadeAtlas(faces,n,sample){
 const pixels=rasterAtlas(faces,n).map(cell=>{
  if(!cell.length)return null;
  const sum=[0,0,0];let total=0;
  for(const {position,normal,weight} of cell){
   const rgb=sample(position,normal);
   for(let k=0;k<3;k++)sum[k]+=weight*rgb[k];
   total+=weight;
  }
  return sum.map(v=>v/total);
 });
 return pad(pixels,n,[0,0,0]);
}
function pad(pixels,n,empty){
 return pixels.map((value,i)=>{
  if(value)return value;
  const x=i%n,y=Math.floor(i/n);
  for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]){
   if(x+dx<0||x+dx>=n||y+dy<0||y+dy>=n)continue;
   const near=pixels[i+dy*n+dx];
   if(near)return near;
  }
  return empty;
 });
}

// Connect triangles sharing a full UV and world edge. A point contact is not a seam
// across which filtering is safe. Report actual shared and filtered texels.
export function atlasQuality(faces,n){
 const cells=rasterAtlas(faces,n);
 const parent=faces.map((_,i)=>i),edges=new Map();
 function root(i){
  while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}
  return i;
 }
 faces.forEach(({uv,corners,a,u,v},i)=>{
  const points=corners??[a,a.map((x,k)=>x+u[k]),a.map((x,k)=>x+v[k])];
  const keys=uv.map((p,k)=>[...p,...points[k]].join(","));
  for(let j=0;j<3;j++){
   const key=[keys[j],keys[(j+1)%3]].sort().join("/");
   if(edges.has(key))parent[root(i)]=root(edges.get(key));
   else edges.set(key,i);
  }
 });
 const ids=new Map(faces.map((face,i)=>[face,root(i)]));
 const owners=cells.map(cell=>cell.length?new Set(cell.map(t=>ids.get(t.face))):null);
 const padded=pad(owners,n,null),mixed=[],bleed=[];
 cells.forEach((cell,i)=>{
  const x=i%n,y=Math.floor(i/n);
  if(owners[i]?.size>1)mixed.push([x,y]);
  const risk=cell.some(({face,poly})=>{
   for(let v=Math.max(0,y-1);v<=Math.min(n-1,y+1);v++)
    for(let u=Math.max(0,x-1);u<=Math.min(n-1,x+1);u++){
     const src=padded[v*n+u];
     if(!src||src.size===1&&src.has(ids.get(face)))continue;
     // Positive bilinear weight extends one texel either side of the centre.
     const a=u-.5,b=v-.5;
     if(area(intersect(poly,[[a,b],[a+2,b],[a+2,b+2],[a,b+2]]))>1e-12)return true;
    }
   return false;
  });
  if(risk)bleed.push([x,y]);
 });
 return {resolution:n,triangles:faces.length,islands:new Set(ids.values()).size,
  occupied:owners.filter(Boolean).length,mixed,bleed};
}
