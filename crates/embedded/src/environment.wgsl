// RGB is linear. Exposure is a camera property and is applied after lighting.
struct LightZone {
    low_fade: vec4<f32>,
    high_sun: vec4<f32>,
    sky: vec4<f32>,
    ground: vec4<f32>,
};
struct ContactShadow {
    center_radius: vec4<f32>,
    height_strength: vec4<f32>,
};
fn contact_visibility(contact:ContactShadow,p:vec3<f32>,n:vec3<f32>) -> f32 {
    let delta=p-contact.center_radius.xyz;
    let radial=1.-smoothstep(0.,contact.center_radius.w,length(delta.xz));
    let vertical=1.-smoothstep(0.,contact.height_strength.x,abs(delta.y));
    return 1.-contact.height_strength.y*radial*vertical*max(0.,n.y);
}
struct SideLight {
    xp:vec4<f32>, xn:vec4<f32>, zp:vec4<f32>, zn:vec4<f32>,
};
fn diffuse_axes(s:SideLight,sky:vec3<f32>,ground:vec3<f32>,n:vec3<f32>)->vec3<f32>{
    if(s.xp.w<0.5){return mix(ground,sky,clamp(n.y*0.5+0.5,0.,1.));}
    let w=n*n;
    return w.x*select(s.xn.xyz,s.xp.xyz,n.x>=0.)
         + w.y*select(ground,sky,n.y>=0.)
         + w.z*select(s.zn.xyz,s.zp.xyz,n.z>=0.);
}
struct EnvironmentLight {
    sky_exposure: vec4<f32>,
    ground_count: vec4<f32>,
    sun: vec4<f32>,
    zones: array<LightZone,8>,
    contacts: array<ContactShadow,8>,
    sides: array<SideLight,9>,
};
struct IncidentLight {
    sky: vec3<f32>,
    ground: vec3<f32>,
    sun: f32,
};
fn zone_weight(zone:LightZone, position:vec3<f32>) -> f32 {
    let delta = max(max(zone.low_fade.xyz-position,position-zone.high_sun.xyz),vec3<f32>(0.));
    return 1.-smoothstep(0.,zone.low_fade.w,length(delta));
}
fn blend_zone(light:IncidentLight, zone:LightZone, weight:f32) -> IncidentLight {
    return IncidentLight(mix(light.sky,zone.sky.xyz,weight),
                         mix(light.ground,zone.ground.xyz,weight),
                         mix(light.sun,zone.high_sun.w,weight));
}
fn hemisphere(light:IncidentLight, direction:vec3<f32>) -> vec3<f32> {
    return mix(light.ground,light.sky,clamp(direction.y*0.5+0.5,0.,1.));
}
