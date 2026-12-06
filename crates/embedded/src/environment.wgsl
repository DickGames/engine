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
struct EnvironmentLight {
    sky_exposure: vec4<f32>,
    ground_count: vec4<f32>,
    sun: vec4<f32>,
    zones: array<LightZone,8>,
    contacts: array<ContactShadow,8>,
};
struct IncidentLight {
    sky: vec3<f32>,
    ground: vec3<f32>,
    sun: f32,
};
fn blend_zone(light:IncidentLight, zone:LightZone, position:vec3<f32>) -> IncidentLight {
    let delta = max(max(zone.low_fade.xyz-position,position-zone.high_sun.xyz),vec3<f32>(0.));
    let weight = 1.-smoothstep(0.,zone.low_fade.w,length(delta));
    return IncidentLight(mix(light.sky,zone.sky.xyz,weight),
                         mix(light.ground,zone.ground.xyz,weight),
                         mix(light.sun,zone.high_sun.w,weight));
}
fn hemisphere(light:IncidentLight, direction:vec3<f32>) -> vec3<f32> {
    return mix(light.ground,light.sky,clamp(direction.y*0.5+0.5,0.,1.));
}
