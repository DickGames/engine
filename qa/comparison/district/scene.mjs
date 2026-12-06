// Metres, Y up. Both adapters consume exactly these unit cube transforms.
export const entities=[]
function box(position,scale,color){
 entities.push({id:String(entities.length),position,scale,color:[...color,1],rotation:[0,0,0,1],shape:'box',visible:true})
}
const stone=[.65,.62,.52],wood=[.5,.25,.12],blue=[.15,.38,.58]
box([0,-.1,0],[36,.2,40],stone)
for(const x of [-5,5])box([x,2,0],[8,4,.2],wood)
for(const x of [-9,9])box([x,2,-6],[.2,4,12],stone)
box([0,2,-12],[18,4,.2],stone)
box([0,4,-6],[18,.2,12],wood)
for(let i=0;i<8;i++)box([0,(i+1)*.09,-5-i*.45],[2,(i+1)*.18,.45],wood)
for(const x of [-6,-3,3,6])for(const z of [-3,-7,3]){
 box([x,.8,z],[1.5,.1,1],wood)
 box([x,.4,z],[.18,.8,.18],stone)
 for(const dz of [-1,1])box([x,.25,z+dz],[.55,.5,.55],blue)
}
for(let i=0;i<30;i++){
 const x=(i%2?1:-1)*(2+Math.floor(i/6)*1.3),z=6+Math.floor(i%6/2)*2
 box([x,1.55,z],[.32,.36,.32],stone)
 box([x,1,z],[.48,.72,.28],blue)
 for(const dx of [-.14,.14])box([x+dx,.32,z],[.18,.64,.2],wood)
}
// Walk in, ascend, turn, return. Interpolate yaw to avoid a zero look vector.
const keys=[[15,1.7,0], [4,1.7,0],[-5,1.7,0],[-8,3.14,0],[-8,3.14,Math.PI],[-5,1.7,Math.PI],[4,1.7,Math.PI],[15,1.7,Math.PI]]
export const cameras=Array.from({length:281},(_,i)=>{
 const k=Math.min(6,Math.floor(i/40)),t=i/40-k
 const [z,y,a]=keys[k].map((v,j)=>v+(keys[k+1][j]-v)*t)
 return {eye:[0,y,z],target:[Math.sin(a),y-.12,z-Math.cos(a)],fov:50}
})
