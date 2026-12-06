// Offline Radiance RGBE. Keep pixels packed and decode before interpolation.
export function decodeHDR(bytes){
 let at=0;
 function line(){
  const end=bytes.indexOf(10,at);
  if(end<0||end>65536)throw Error("Invalid HDR header");
  const text=bytes.toString("ascii",at,end).trim();
  at=end+1;return text;
 }
 if(!["#?RADIANCE","#?RGBE"].includes(line()))throw Error("Expected Radiance HDR");
 let format="";
 for(let s=line();s;s=line())if(s.startsWith("FORMAT="))format=s.slice(7);
 if(format!=="32-bit_rle_rgbe")throw Error("Expected RGBE HDR format");
 const match=/^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/.exec(line());
 if(!match)throw Error("Expected Y then X HDR scanlines");
 const h=Number(match[2]),w=Number(match[4]);
 if(!h||w!==2*h||w>8192)throw Error("Expected 2:1 HDR panorama up to 8192x4096");
 const pixels=Buffer.alloc(w*h*4);
 function take(n){
  if(at+n>bytes.length)throw Error("Truncated HDR pixels");
  const start=at;at+=n;return start;
 }
 for(let y=0;y<h;y++){
  const row=y*w*4;
  if(w>=8&&bytes[at]===2&&bytes[at+1]===2&&bytes[at+2]<128){
   if(bytes.readUInt16BE(take(4)+2)!==w)throw Error("Wrong HDR scanline width");
   for(let c=0;c<4;c++){
    for(let x=0;x<w;){
     const code=bytes[take(1)],repeat=code>128,n=repeat?code-128:code;
     if(!n||x+n>w)throw Error("Invalid HDR run length");
     const start=take(repeat?1:n);
     for(let j=0;j<n;j++)pixels[row+4*(x++)+c]=bytes[start+(repeat?0:j)];
    }
   }
  }else{
   const start=take(4*w);
   bytes.copy(pixels,row,start,start+4*w);
   for(let x=row;x<row+4*w;x+=4)
    if(pixels[x]===1&&pixels[x+1]===1&&pixels[x+2]===1)throw Error("Legacy HDR repeat encoding unsupported");
  }
 }
 function index(x,y){
  x=(x%w+w)%w;y=Math.max(0,Math.min(h-1,y));
  return 4*((match[1]==="-"?y:h-1-y)*w+(match[3]==="+"?x:w-1-x));
 }
 return ({yawDegrees=0,exposureEV=0}={})=>{
  const gain=2**exposureEV,turn=yawDegrees/360;
  return ([x,y,z])=>{
   const u=w*(.5+Math.atan2(x,z)/(2*Math.PI)-turn)-.5;
   const v=h*Math.acos(Math.min(1,Math.max(-1,y)))/Math.PI-.5;
   const i=Math.floor(u),j=Math.floor(v),a=u-i,b=v-j;
   const rgb=[0,0,0];
   for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
    const p=index(i+dx,j+dy),e=pixels[p+3];
    if(!e)continue;
    const weight=gain*2**(e-136)*(dx?a:1-a)*(dy?b:1-b);
    for(let c=0;c<3;c++)rgb[c]+=pixels[p+c]*weight;
   }
   return rgb;
  };
 };
}
