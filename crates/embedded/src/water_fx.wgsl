// Binding-free water functions. Distances in metres and time in seconds.
// u runs from outlet (0) to impact (1). The envelope pins both ends.
fn flow_displacement(u:f32, seed:f32, time:f32, radial:vec3<f32>, width:f32)->vec3<f32>{
 let pulse=u*24.-time*14.+seed;
 let w=u*(1.-u)*4.;
 let ripple=sin(pulse)+.45*sin(pulse*1.72+seed);
 let sway=vec3<f32>(sin(pulse*.52),sin(pulse*.61+1.),cos(pulse*.49+seed));
 return width*w*(radial*(.22*ripple-.16*u)+sway*(.12+.34*u*u));
}

// Continuous longitudinal filaments with broken highlights downstream.
fn flow_jet(u:f32,seed:f32,time:f32,n:vec3<f32>,eye:vec3<f32>,body:vec3<f32>)->vec3<f32>{
 let phase=seed+u*39.-time*19.;
 let side=dot(n,vec3<f32>(.71,.19,-.63));
 let thread=sin(16.*side+1.3*sin(phase*.44)+seed);
 let flash=smoothstep(.62,1.32,sin(phase)+.52*sin(phase*2.31+thread));
 let rim=1.-clamp(abs(dot(eye,n)),0.,1.);
 let strand=smoothstep(.48,1.,thread)*(.26+.23*sin(phase*.67));
 return mix(body,vec3<f32>(.84,1.06,1.14),clamp(.09+.65*rim+strand+.54*flash,0.,1.));
}

// xy: travelling wave gradient, z: aeration, w: broken ring crests.
fn flow_impact(delta:vec2<f32>,radius:f32,time:f32,noise:f32)->vec4<f32>{
 let d=length(delta)/max(radius,.001);
 let phase=d*9.-time*9.+noise*.84;
 let attenuation=exp(-.8*d);
 let crown=pow(max(0.,sin(phase)),6.)*attenuation;
 let foam=(1.-smoothstep(.24,1.18,d+.39*(noise-.5)))*(.48+.55*noise);
 return vec4<f32>(delta/max(.001,length(delta))*cos(phase)*attenuation,foam,crown);
}

// Procedural caustic texture. Supply advected bed coordinates for a current.
fn flow_caustics(uv:vec2<f32>,time:f32)->f32{
 let cell=uv+sin(uv.yx*.73+time)*1.35;
 let lines=abs(sin(cell.x+time*.45)+cos(cell.y-time*.69));
 return pow(max(0.,1.-lines),5.);
}

// Horizontal travel of a refracted camera ray per metre below the surface.
fn flow_refraction(eye:vec3<f32>,normal:vec3<f32>)->vec2<f32>{
 let ray=refract(-eye,normal,.75);
 return ray.xz/max(.28,-ray.y);
}
