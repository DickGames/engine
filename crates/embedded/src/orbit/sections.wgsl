// All depths in one architectural section share exactly the same projected edge.
fn section_coverage(id:f32,clip:vec4<f32>,oval:vec4<f32>,ids:vec4<f32>,fade:vec4<f32>,whole:bool,rounded:bool)->f32{
 if(id<0.5){return 1.;}
 let amount=dot(select(vec4<f32>(0.),fade,ids==vec4<f32>(id)),vec4<f32>(1.));
 if(whole || amount<=0.){return 1.-amount;}
 let q=(clip.xy/clip.w-oval.xy)/max(oval.zw,vec2<f32>(0.0001));
 if(rounded){
   let edge=length(vec2<f32>(q.x/2.3,min(q.y,0.)/1.06));
   return select(1.,1.-amount,edge<1.);
 }
 let r=length(q);
 return 1.-amount*(1.-smoothstep(0.92,1.08,r));
}
