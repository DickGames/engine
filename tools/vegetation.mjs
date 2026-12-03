// Offline tree recipes, in local metres (+Y up). No renderer or project assets.
const add = (a,b) => a.map((v,i)=>v+b[i])
const scale = (a,k) => a.map(v=>v*k)
const polar = (a,w,y) => [Math.sin(a)*w,y,Math.cos(a)*w]

/** Generate tapered stems, indexed palm blades and crown cluster anchors.
 * Height is nominal, including the crown. Seed is an unsigned 32-bit integer.
 * Geometry is local so moving an instance never changes its shape.
 */
export function generateTree({species, height=6, seed=0}) {
  if (!['palm','broadleaf'].includes(species)) throw new RangeError('Unknown tree species')
  if (!Number.isFinite(height) || height<1 || height>100) throw new RangeError('Height must be 1–100 metres')
  if (!Number.isInteger(seed) || seed<0 || seed>0xffffffff) throw new RangeError('Expected uint32 seed')
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
  const stems=[], blades=[], clusters=[]
  const stem=(from,to,base,tip)=>stems.push({from,to,base,tip})
  const cluster=(center,radius,outer)=>clusters.push({center,radius,outer,rotation:random()*Math.PI})
  const phase=random()*Math.PI*2, lean=polar(phase,.28+random()*.64,0)
  const trunk=u=>add([0,4.92*u,0],scale(lean,u*u))
  if (species==='palm') {
    for(let i=0;i<10;i++) stem(trunk(i/10),trunk((i+1)/10),.21-i*.009,.21-(i+1)*.009)
    for(let j=0;j<16;j++){
      const a=phase+j*2.4,length=2.1+random()*1.18,rise=1.15+j*.17+random()*.5
      const point=u=>add(trunk(1),polar(a+.18*u,length*u,rise*u-3.1*u*u))
      const positions=[],indices=[]
      // Continuous central rib with folded, drooping leaflets.
      for(let i=0;i<=12;i++){
        const u=i/12,w=.025+.042*(1-u)
        for(const sign of [-1,1]) positions.push(add(point(u),polar(a+Math.PI/2,w*sign,0)))
        if(i){const k=2*i;indices.push(k-2,k,k+1,k-2,k+1,k-1)}
      }
      for(let i=0;i<12;i++)for(const sign of [-1,1]){
        const u=i/12,k=positions.length,b=2*i+(sign>0?1:0)
        const w=(.12+.46*Math.sin(Math.PI*u))*(.85+.25*random())
        const tip=add(point(u+.14),polar(a+sign*Math.PI/2,w,-.18-random()*.24))
        positions.push(add(scale(add(positions[b],tip),.5),[0,.075,0]),tip)
        const faces=[b,b+2,k,b+2,k+1,k]
        indices.push(...(sign>0?faces:faces.reverse()))
      }
      blades.push({positions,indices})
    }
  } else {
    const width=1.8+random()*.82,flatten=.55+random()*.42,arms=5+Math.floor(3*random())
    const base=trunk(.41)
    stem([0,0,0],base,.28,.19)
    for(let i=0;i<arms;i++){
      const a=phase+i*2.4+random()*.34,w=width*(.57+.52*random()),lift=6*(.32+.24*random())
      const elbow=add(base,polar(a-.34,.37*w,lift*.53))
      const fork=add(base,polar(a,.69*w,lift*.75))
      stem(base,elbow,.145,.10)
      stem(elbow,fork,.103,.069)
      for(const sign of [-1,1]){
        const end=add(fork,polar(a+sign*(.44+random()*.81),.42*w,lift*.25+sign*.23))
        stem(fork,end,.07,.023)
        cluster(end,.8,false)
        for(let j=0;j<6;j++){
          const q=add(end,polar(j*2.4+a,.2+random()*.69,(random()-.28)*flatten))
          const size=.48+random()*.52
          cluster(q,size,j!==0)
          if(j%2===0) cluster(add(q,[0,-size*.66,0]),size*.42,true)
        }
      }
    }
  }
  const factor=height/6
  for(const s of stems){
    s.from=scale(s.from,factor);s.to=scale(s.to,factor)
    s.base*=factor;s.tip*=factor
  }
  for(const b of blades)b.positions=b.positions.map(p=>scale(p,factor))
  for(const c of clusters){c.center=scale(c.center,factor);c.radius*=factor}
  return {stems,blades,clusters}
}
