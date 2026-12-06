// Deterministic public storefronts. Each close mesh has its own masonry texture,
// window layout and trim. Eight low-detail silhouettes repeat along the street.
import {Document,NodeIO} from "@gltf-transform/core";
import {crc32,deflateSync} from "node:zlib";
import {join} from "node:path";

const uint=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b};
function chunk(type,data){
  const body=Buffer.concat([Buffer.from(type),data]);
  return Buffer.concat([uint(data.length),body,uint(crc32(body))]);
}
function facade(seed,size){
  const pixels=Buffer.alloc(size*(size*3+1));
  let state=seed+1;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const mortar=y%12===0||(x+12*(Math.floor(y/12)%2))%24===0;
    const shade=mortar?24:(state>>>28)-8;
    const rgb=[155+(seed%8)*17%68,105+(seed%8)*11%83,78+(seed%8)*7%84];
    for(let c=0;c<3;c++)pixels[y*(size*3+1)+1+x*3+c]=rgb[c]+shade;
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([uint(size),uint(size),Buffer.from([8,2,0,0,0])])),
    chunk("IDAT",deflateSync(pixels)),chunk("IEND",Buffer.alloc(0))]);
}
const io=new NodeIO();
export async function makeFacade(root,seed,near){
  const doc=new Document(),buffer=doc.createBuffer(),mesh=doc.createMesh();
  doc.createScene().addChild(doc.createNode().setMesh(mesh));
  const tex=doc.createTexture().setImage(facade(seed,near?256:32)).setMimeType("image/png");
  const colors=[[1,1,1,1],[.06,.17,.21,1],[.94,.79,.51,1],[.16,.38,.31,1]];
  const parts=colors.map(()=>({p:[],n:[],uv:[],indices:[]}));
  function box(material,x,y,z,w,h,d){
    const {p,n,uv,indices}=parts[material];
    for(let axis=0;axis<3;axis++)for(const sign of [-1,1]){
      const base=p.length/3;
      for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
        const q=[0,0,0];q[axis]=sign;q[(axis+1)%3]=(2*u-1)*sign;q[(axis+2)%3]=2*v-1;
        p.push(x+q[0]*w/2,y+q[1]*h/2,z+q[2]*d/2);
        n.push(...q.map((_,i)=>i===axis?sign:0));uv.push(u,v);
      }
      indices.push(base,base+1,base+2,base,base+2,base+3);
    }
  }
  const floors=2+(seed%8)%3,h=1.9*floors;
  box(0,0,h/2,0,1.96,h,2);
  box(1,0,.75,1.01,1.6,1.5,.04);
  if(near){
    box(3,0,1.55,1.22,1.84,.13,.52);
    box(2,0,h,0,2,.15,2.12);
    for(let floor=1;floor<floors;floor++){
      const count=2+(seed+floor)%2;
      for(let j=0;j<count;j++){
        const x=((j+.5)/count-.5)*1.85,y=1.9*floor+.9,w=1.34/count;
        box(1,x,y,1.03,w,1.1,.08);
        box(2,x,y-.56,1.08,w+.1,.08,.18);
        box(2,x,y,1.09,.035,1.1,.03);
      }
    }
  }
  const attr=(type,data,ArrayType=Float32Array)=>doc.createAccessor().setType(type).setArray(new ArrayType(data)).setBuffer(buffer);
  parts.forEach(({p,n,uv,indices},i)=>{
    if(!p.length)return;
    const mat=doc.createMaterial().setMetallicFactor(0).setBaseColorFactor(colors[i]);
    if(!i)mat.setBaseColorTexture(tex);
    mesh.addPrimitive(doc.createPrimitive().setMaterial(mat).setIndices(attr("SCALAR",indices,Uint16Array))
      .setAttribute("POSITION",attr("VEC3",p)).setAttribute("NORMAL",attr("VEC3",n)).setAttribute("TEXCOORD_0",attr("VEC2",uv)));
  });
  await io.write(join(root,"assets",(near?"shop":"far")+seed+".glb"),doc);
}
