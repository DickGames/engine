// Binding-free water functions. Distances in metres and time in seconds.
// u runs from outlet (0) to impact (1). The envelope pins both ends.
fn flow_displacement(u:f32, seed:f32, time:f32, radial:vec3<f32>, width:f32)->vec3<f32>{
 let pulse=u*24.-time*14.+seed;
 let w=u*(1.-u)*4.;
 let ripple=sin(pulse)+.45*sin(pulse*1.72+seed);
 let sway=vec3<f32>(sin(pulse*.52),sin(pulse*.61+1.),cos(pulse*.49+seed));
 return width*w*(radial*(.19*ripple-.4*u)+sway*(.09+.55*u*u));
}

// Continuous longitudinal filaments with broken highlights downstream.
fn flow_jet(u:f32,seed:f32,time:f32,n:vec3<f32>,eye:vec3<f32>,body:vec3<f32>)->vec3<f32>{
 let phase=seed+u*39.-time*19.;
 let side=dot(n,vec3<f32>(.71,.19,-.63));
 let thread=sin(11.*side+.65*sin(phase*.39)+seed);
 let rim=1.-clamp(abs(dot(eye,n)),0.,1.);
 let reflected=reflect(-eye,n);
 let sky=smoothstep(-.26,.35,reflected.y+.24*thread);
 let sheen=pow(max(0.,cos(side*8.+.65*sin(phase*.36))),10.);
 let flash=smoothstep(.76,1.31,sin(phase)+.51*sin(phase*1.86+thread));
 let core=mix(body*.72,vec3<f32>(.46,.84,.9),sky*.74+.12*thread);
 return mix(core,vec3<f32>(.95,1.1,1.15),clamp(.78*rim+sheen*.67+flash*(.16+.48*u),0.,1.));
}

// Stretch a unit bead in its instantaneous direction of travel. Approximate
// volume conservation avoids large white blobs at high speed.
fn flow_bead(local:vec3<f32>,velocity:vec3<f32>,age:f32)->vec3<f32>{
 let speed=length(velocity);
 let axis=velocity/max(.001,speed);
 let stretch=1.+min(1.55,speed*.48);
 let along=dot(local,axis)*axis;
 let envelope=smoothstep(0.,.09,age)*(1.-smoothstep(.88,1.,age));
 return envelope*((local-along)*inverseSqrt(stretch)+along*stretch);
}

fn flow_drop_light(n:vec3<f32>,eye:vec3<f32>,body:vec3<f32>)->vec3<f32>{
 let rim=1.-clamp(abs(dot(eye,n)),0.,1.);
 let reflection=reflect(-eye,n);
 let highlight=pow(max(0.,dot(reflection,normalize(vec3<f32>(-.4,.84,.33)))),12.);
 let edge=.24+.45*rim+.31*smoothstep(-.1,.68,reflection.y);
 return mix(body,vec3<f32>(.84,1.04,1.12),edge)+vec3<f32>(1.5*highlight);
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
