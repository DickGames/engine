const street=[0,0,4],inside=[0,0,-2],top=[0,2,-9]
const climb=[inside,[0,0,-3],[0,2,-8],top]
const walk=path=>({ticks:450,walk:{actor:'player',pivotY:.7,radius:.07,vertical:.32,requireFloor:true,path}})
const enter=walk([street,inside]),leave=walk([inside,street])
const up=walk(climb),down=walk([...climb].reverse())
const message=equals=>({path:['hud','message'],equals})
const sit=id=>({ticks:1,input:{interact:true},checks:[message('Seated at '+id+'/seat'),
  {entity:'player',path:['position','1'],min:.85}]})
const stand=z=>({ticks:1,input:{interact:true},checks:[message('Standing'),
  ...[0,.7,z].map((n,i)=>({entity:'player',path:['position',String(i)],min:n-.09,max:n+.09}))]})
export const routes={
  enter:[enter],
  indoor:[enter,sit('indoor'),{ticks:1},stand(-2)],
  outdoor:[enter,leave,sit('outdoor'),{ticks:1},stand(4)],
  climb:[enter,up],
  return:[enter,up,down,leave]
}
export const tour=[{ticks:1,capture:true},{...enter,capture:true}, {...sit('indoor'),capture:true},{ticks:1},stand(-2),
  {...up,capture:true},down,leave,{...sit('outdoor'),capture:true},{ticks:1},stand(4)]
