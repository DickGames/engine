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

// Keep a low wall outline. When a solid would push the lens past the comfort
// limit, open only the foreground between the subject and the lens.
fn arm_cut(p:vec3<f32>,eye:vec3<f32>,anchor:vec3<f32>,sill:f32,section:bool,fallback:bool)->bool{
 if(p.y<=sill){return false;}
 if(section){return true;}
 if(!fallback){return false;}
 let axis=eye-anchor;
 let t=dot(p-anchor,axis)/max(dot(axis,axis),0.001);
 let side=length(p-anchor-axis*t);
 return t>0.04 && t<1.06 && side<1.05+t*1.4;
}

// Matches camera::WallSelection::uniform. Zero is permanent geometry.
fn wall_hidden(id:f32,a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,building:vec4<f32>)->bool{
 let key=vec4<f32>(id);
 return id>0. && (any(key==a)||any(key==b)||any(key==c)||(id>=building.x && id<=building.y));
}

// Fixed-angle orbit. Clear the immediate lens even when passing through
// a trunk. Only unsectioned blockers get a wider, feathered opening.
fn foreground_coverage(p:vec3<f32>,eye:vec3<f32>,subject:vec3<f32>,open:bool)->f32{
 let delta=p-eye;
 let lens=smoothstep(.20,.46,length(delta));
 if(!open || p.y<subject.y-.78){return lens;}
 let axis=subject-eye;
 let t=dot(delta,axis)/max(dot(axis,axis),.001);
 if(t<0. || t>1.04){return lens;}
 let edge=length(delta-axis*t);
 let radius=mix(.62,1.04,min(t,1.));
 return min(lens,smoothstep(radius,radius+.28,edge));
}
