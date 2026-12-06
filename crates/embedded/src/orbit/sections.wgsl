// All depths in one architectural section share exactly the same projected edge.
fn section_coverage(id:f32,clip:vec4<f32>,oval:vec4<f32>,ids:vec4<f32>,fade:vec4<f32>,whole:bool)->f32{
 if(id<0.5){return 1.;}
 let amount=dot(select(vec4<f32>(0.),fade,ids==vec4<f32>(id)),vec4<f32>(1.));
 if(whole || amount<=0.){return 1.-amount;}
 let r=length((clip.xy/clip.w-oval.xy)/max(oval.zw,vec2<f32>(0.0001)));
 return 1.-amount*(1.-smoothstep(0.92,1.08,r));
}
