import {puppet} from './puppet.mjs'

function ramp(t,start,end){
  const x=Math.max(0,Math.min(1,(t-start)/(end-start)))
  return x*x*(3-2*x)
}
function blend(a,b,t){return a.map((x,i)=>x+(b[i]-x)*t)}

// A hinged gate, two independent IK goals and a hand-to-table handoff.
// Local dimensions in metres. The table surface is at y=1.59.
export function serve(t,clock,crouch=false){
  const approach=ramp(t,2.6,3.65),angle=ramp(t,3.65,4.48)*1.18
  const base=[-.62,.49,-.65+.85*approach]
  const hinge=[-1.42,1.72,.45]
  const gateAt=d=>[hinge[0]+d*Math.cos(angle),hinge[1],hinge[2]-d*Math.sin(angle)]
  const knob=gateAt(.48)
  const handover=[-.32,1.59,.31]
  const resting=[-.30,1.65,.35]
  const place=ramp(t,4.48,5)
  const released=t>=5
  const right=blend([-.32,1.87,base[2]+.38],handover,place)
  const left=blend([-.96,1.57,base[2]+.1],knob,ramp(t,3.3,3.65)*(1-ramp(t,4.48,4.85)))
  const pose=puppet({base,t:clock,height:2,mode:crouch?'crouch':t>2.6&&t<3.65?'walk':'serve',
    rightTarget:crouch?undefined:blend(right,[-.3,1.45,.2],ramp(t,5,5.5)),
    leftTarget:crouch?undefined:left,cupPosition:released?resting:undefined})
  const wood=[.34,.125,.045]
  pose.boxes.push(
    {p:[-.22,1.545,.55],size:[.65,.09,.57],color:wood},
    {p:[-.20,.99,.56],size:[.13,1.04,.13],color:wood},
    {p:[hinge[0],1.19,hinge[2]],size:[.09,1.46,.09],color:wood},
    {p:[...gateAt(.26)],size:[.52,.11,.07],rot:[0,angle,0],color:wood},
    {p:knob,size:[.09,.09,.09],color:[1,.55,.07],metal:.55})
  for(const d of [.08,.24,.4]){
    const p=gateAt(d)
    pose.boxes.push({p:[p[0],1.12,p[2]],size:[.12,1.11,.055],rot:[0,angle,0],color:wood})
  }
  return {...pose,knob,angle,owner:released?'table':'hand'}
}
