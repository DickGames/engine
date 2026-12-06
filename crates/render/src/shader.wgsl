struct PointLamp {pos:vec4<f32>, power:vec4<f32>};
struct Projection { origin_count:vec4<f32>, extent_axis:vec4<f32>, start:vec4<f32> };
struct PlanarMap { counts:vec4<f32>, planes:array<Projection,8>, pixels:array<vec4<f32>,768> };
struct Scene { clip:mat4x4<f32>, eye:vec4<f32>, light:vec4<f32>, render_settings:vec4<f32>, shadow_view:mat4x4<f32>,points:array<PointLamp,4>,environment:EnvironmentLight };
struct Model { model:mat4x4<f32>, normal:mat4x4<f32>, tint:vec4<f32> };
struct Mat { color:vec4<f32>, params:vec4<f32>, flags:vec4<f32> };
struct Bones { m:array<mat4x4<f32>,64> };
@group(0) @binding(0) var<uniform> scene:Scene;
@group(1) @binding(0) var<uniform> mat:Mat;
@group(1) @binding(1) var tex:texture_2d<f32>;
@group(1) @binding(2) var mr:texture_2d<f32>;
@group(1) @binding(3) var normaltex:texture_2d<f32>;
@group(1) @binding(4) var samp:sampler;
@group(1) @binding(5) var mr_sampler:sampler;
@group(1) @binding(6) var normal_sampler:sampler;
@group(2) @binding(0) var<uniform> bones:Bones;
struct Out { @builtin(position) clip:vec4<f32>, @location(0) world:vec3<f32>, @location(1) normal:vec3<f32>, @location(2) uv:vec2<f32>, @location(3) color:vec4<f32>, @location(4) atlas:vec3<f32> };
struct ReflectionBox { low_fade:vec4<f32>, high_scale:vec4<f32>, center_lod:vec4<f32> };
@group(3) @binding(3) var<uniform> probe:ReflectionBox;
@group(3) @binding(4) var reflected_cube:texture_cube<f32>;
@group(3) @binding(5) var reflected_sampler:sampler;
@group(3) @binding(6) var<uniform> other_probe:ReflectionBox;
@group(3) @binding(7) var other_cube:texture_cube<f32>;
fn probe_weight(box_info:ReflectionBox,p:vec3<f32>)->f32{
    if(box_info.high_scale.w<=0.){return 0.;}
    let edge=min(p-box_info.low_fade.xyz,box_info.high_scale.xyz-p);
    return smoothstep(0.,box_info.low_fade.w,min(edge.x,min(edge.y,edge.z)));
}
fn probe_ray(box_info:ReflectionBox,p:vec3<f32>,ray:vec3<f32>)->vec3<f32>{
    let travel=select(p-box_info.low_fade.xyz,box_info.high_scale.xyz-p,ray>=vec3<f32>(0.))/max(abs(ray),vec3<f32>(0.000001));
    return p+ray*min(travel.x,min(travel.y,travel.z))-box_info.center_lod.xyz;
}
fn local_reflection(p:vec3<f32>,ray:vec3<f32>,rough:f32,fallback:vec3<f32>)->vec3<f32>{
    let a=probe_weight(probe,p);
    let b=probe_weight(other_probe,p);
    var light=fallback*max(0.,1.-(a+b));
    if(a>0.){
        let c=textureSampleLevel(reflected_cube,reflected_sampler,probe_ray(probe,p,ray),rough*probe.center_lod.w).rgb;
        light+=c*c*(probe.high_scale.w*a);
    }
    if(b>0.){
        let c=textureSampleLevel(other_cube,reflected_sampler,probe_ray(other_probe,p,ray),rough*other_probe.center_lod.w).rgb;
        light+=c*c*(other_probe.high_scale.w*b);
    }
    return light/max(1.,a+b);
}
@group(3) @binding(2) var<uniform> baked:PlanarMap;
@group(3) @binding(0) var shadowmap:texture_depth_2d;
@group(3) @binding(1) var shadow_sampler:sampler_comparison;
@vertex fn vs(@location(0) pos:vec3<f32>,@location(1) n:vec3<f32>,@location(2) uv:vec2<f32>,@location(3) color:vec4<f32>,@location(4) j:vec4<u32>,@location(5) w:vec4<f32>,@location(6) m0:vec4<f32>,@location(7) m1:vec4<f32>,@location(8) m2:vec4<f32>,@location(9) m3:vec4<f32>,@location(10) n0:vec4<f32>,@location(11) n1:vec4<f32>,@location(12) n2:vec4<f32>,@location(13) tint:vec4<f32>,@location(14) uv1:vec2<f32>)->Out{
    var p=vec4<f32>(pos,1.);var norm=n;
    if(dot(w,vec4<f32>(1.))>0.001){
        let s=bones.m[min(j.x,63u)]*w.x+bones.m[min(j.y,63u)]*w.y+bones.m[min(j.z,63u)]*w.z+bones.m[min(j.w,63u)]*w.w;
        p=s*p;norm=(s*vec4<f32>(norm,0.)).xyz;
    }
    var o:Out;let wp=mat4x4<f32>(m0,m1,m2,m3)*p;o.clip=scene.clip*wp;o.world=wp.xyz;o.normal=mat3x3<f32>(n0.xyz,n1.xyz,n2.xyz)*norm;o.uv=uv;o.atlas=vec3<f32>(uv1,n0.w);o.color=color*tint;return o;
}
@fragment fn fs_shadow(i:Out){
    let alpha=textureSample(tex,samp,i.uv).a*i.color.a*mat.color.a;
    if (alpha<mat.params.w){discard;}
}
// Replace only the diffuse environment term. Direct lamps, sun, specular
// response and contacts remain dynamic. UV axes follow world XYZ order.
fn project_diffuse(plane:Projection,p:vec3<f32>,n:vec3<f32>,fallback:vec3<f32>)->vec3<f32>{
    let count=u32(plane.origin_count.w);
    if(count<2u){return fallback;}
    let delta=p-plane.origin_count.xyz;
    let extent=plane.extent_axis;
    if(extent.w==0.){return fallback;}
    let axis=u32(abs(extent.w))-1u;
    var uv=delta.xy;
    if(axis==0u){uv=delta.yz;}
    if(axis==1u){uv=delta.xz;}
    uv=uv/extent.xy;
    let weight=max(0.,n[axis]*sign(extent.w))*(1.-smoothstep(0.,extent.z,abs(delta[axis])));
    if(weight<=0. || any(uv<vec2<f32>(0.)) || any(uv>vec2<f32>(1.))){return fallback;}
    return mix(fallback,lookup_diffuse(plane,uv*f32(count-1u)),weight);
}
fn lookup_diffuse(plane:Projection,grid:vec2<f32>)->vec3<f32>{
    let count=u32(plane.origin_count.w);
    let cell=min(vec2<u32>(grid),vec2<u32>(count-2u));
    let t=grid-vec2<f32>(cell);
    let a=u32(plane.start.x)+cell.y*count+cell.x;
    let b=a+count;
    let row0=mix(baked.pixels[a].xyz,baked.pixels[a+1u].xyz,t.x);
    let row1=mix(baked.pixels[b].xyz,baked.pixels[b+1u].xyz,t.x);
    return mix(row0,row1,t.y);
}
fn mapped_diffuse(atlas:vec3<f32>,p:vec3<f32>,n:vec3<f32>,fallback:vec3<f32>)->vec3<f32>{
    let slot=u32(round(atlas.z));
    if(slot>0u && slot<=u32(baked.counts.x) && all(atlas.xy>=vec2<f32>(0.))){
        let plane=baked.planes[slot-1u];
        let size=plane.origin_count.w;
        return lookup_diffuse(plane,clamp(atlas.xy*size-0.5,vec2<f32>(0.),vec2<f32>(size-1.)));
    }
    var result=fallback;
    for(var k=0u;k<8u;k+=1u){
        if(k>=u32(baked.counts.x)){break;}
        result=project_diffuse(baked.planes[k],p,n,result);
    }
    return result;
}
@fragment fn fs(i:Out,@builtin(front_facing) front:bool)->@location(0) vec4<f32>{
    let base=textureSample(tex,samp,i.uv)*i.color*mat.color;
    let orm=textureSample(mr,mr_sampler,i.uv);let nm=textureSample(normaltex,normal_sampler,i.uv).xyz*2.-1.;
    let px=dpdx(i.world);let py=dpdy(i.world);let tx=dpdx(i.uv);let ty=dpdy(i.uv);
    if(base.a<mat.params.w){discard;}
    var n=normalize(i.normal)*select(-1.,1.,front);
    if(mat.flags.x>0.5){
        let dx=cross(py,n);let dy=cross(n,px);let tangent=dx*tx.x+dy*ty.x;let bitangent=dx*tx.y+dy*ty.y;let f=inverseSqrt(max(0.000001,max(dot(tangent,tangent),dot(bitangent,bitangent))));n=normalize(mat3x3<f32>(tangent*f,bitangent*f,n)*nm);
    }
    var rgb=base.rgb;
    if(mat.params.z<0.5){
        let l=normalize(scene.light.xyz);let v=normalize(scene.eye.xyz-i.world);let h=normalize(l+v);
        let nv=max(dot(n,v),0.001);let nl=max(dot(n,l),0.);let nh=max(dot(n,h),0.);let vh=max(dot(v,h),0.);
        let metal=orm.b*mat.params.y;let rough=clamp(orm.g*mat.params.x,0.08,1.);
        let a2=rough*rough*rough*rough;let d=nh*nh*(a2-1.)+1.;
        let dist=a2/(3.14159265*d*d+0.000001);
        let vis=0.5/max(0.0001,nl*sqrt(nv*nv*(1.-a2)+a2)+nv*sqrt(nl*nl*(1.-a2)+a2));
        let f0=mix(vec3<f32>(0.04),base.rgb,metal);let fres=f0+(1.-f0)*pow(1.-vh,5.);
        let diffuse=base.rgb*(1.-metal)*(1.-fres)/3.14159265;
        var shade=1.;
        if(scene.render_settings.z>0.5){
            let shadowpos=scene.shadow_view*vec4<f32>(i.world,1.);
            let uv=shadowpos.xy*vec2<f32>(0.5,-0.5)+0.5;
            if(all(uv>=vec2<f32>(0.)) && all(uv<=vec2<f32>(1.))){
                shade=filtered_shadow(shadowmap,shadow_sampler,uv,shadowpos.z-0.0006);
            }
        }
        var indirect=base.rgb*scene.render_settings.y;
        var sun=1.;
        let count=scene.environment.ground_count.w;
        if(count>=0.){
            var incoming=IncidentLight(scene.environment.sky_exposure.xyz,scene.environment.ground_count.xyz,scene.environment.sun.x);
            let directional=scene.environment.sun.z>0.5;
            var diffuse_env=vec3<f32>(0.);
            if(directional){diffuse_env=diffuse_axes(scene.environment.sides[0],incoming.sky,incoming.ground,n);}
            for(var k=0u;k<8u;k+=1u){
                if(f32(k)>=count){break;}
                let zone=scene.environment.zones[k];
                let weight=zone_weight(zone,i.world);
                if(weight>0.){
                    if(directional){
                        diffuse_env=mix(diffuse_env,diffuse_axes(scene.environment.sides[k+1u],zone.sky.xyz,zone.ground.xyz,n),weight);
                    }
                    incoming=blend_zone(incoming,zone,weight);
                }
            }
            if(!directional){diffuse_env=hemisphere(incoming,n);}
            sun=incoming.sun;
            let reflected=reflect(-v,n);
            let environment_fresnel=f0+(max(vec3<f32>(1.-rough),f0)-f0)*pow(1.-nv,5.);
            let reflected_light=local_reflection(i.world,reflected,rough,mix(hemisphere(incoming,reflected),(incoming.sky+incoming.ground)*0.5,rough*rough));
            indirect=base.rgb*(1.-metal)*(1.-environment_fresnel)*mapped_diffuse(i.atlas,i.world,n,diffuse_env)
                +environment_fresnel*reflected_light*(1.-0.5*rough);
        }
        rgb=indirect+(diffuse+dist*vis*fres)*scene.light.w*sun*nl*shade;
        for(var j=0u;j<4u;j+=1u){
            if(f32(j)>=scene.render_settings.w){break;}
            let lamp=scene.points[j];let delta=lamp.pos.xyz-i.world;let dist2=max(dot(delta,delta),0.0001);
            let extent=max(0.,1.-dist2/max(lamp.pos.w*lamp.pos.w,0.00001));
            rgb+=base.rgb*lamp.power.rgb*lamp.power.w*extent*extent*max(dot(n,delta*inverseSqrt(dist2)),0.)/(1.+dist2);
        }
        var visibility=1.;
        for(var k=0u;k<8u;k+=1u){
            if(f32(k)>=scene.environment.sun.y){break;}
            visibility=min(visibility,contact_visibility(scene.environment.contacts[k],i.world,n));
        }
        rgb*=visibility;
    }
    rgb*=scene.environment.sky_exposure.w;
    if(scene.render_settings.x>0.5){rgb=select(1.055*pow(max(rgb,vec3<f32>(0.)),vec3<f32>(1./2.4))-0.055,12.92*rgb,rgb<=vec3<f32>(0.0031308));}
    return vec4<f32>(rgb,base.a);
}
