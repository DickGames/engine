// Standard WebGPU depth (near 0, far 1). The base stores an upper bound on
// the nearest guaranteed opaque depth across the *whole* tile, including its
// edges. Empty space is 1. Coarser levels always take the maximum.
struct Frame {
    view: mat4x4<f32>,
    boxes: u32,
    draws: u32,
    pad: vec2<u32>,
}
struct Solid { planes: array<vec4<f32>,6> }
struct Query { lo: vec4<f32>, hi: vec4<f32>, args: vec4<u32> }
struct Draw { indices:u32, instances:u32, first:u32, base:i32, first_instance:u32 }
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage,read> solids: array<Solid>;
@group(0) @binding(2) var<storage,read> queries: array<Query>;
@group(0) @binding(3) var<storage,read_write> pyramid: array<f32>;
@group(0) @binding(4) var<storage,read_write> commands: array<Draw>;

// Pack levels from the root to the leaves. Widths are powers of two.
fn offset(width:u32)->u32{return (width*width-1u)/3u;}
@compute @workgroup_size(8,8)
fn cover(@builtin(global_invocation_id) id:vec3<u32>){
    let center=(vec2<f32>(id.xy)+0.5)/64.-1.;
    var depth=1.;
    for(var b=0u;b<frame.boxes;b++){
        var front=0.;
        var back=1.;
        // Intersect the six projected half-spaces with the tile. A shared
        // depth interval proves every ray crosses the trusted solid volume.
        for(var i=0u;i<6u;i++){
            let p=solids[b].planes[i];
            let margin=(abs(p.x)+abs(p.y))*(1./128.+0.00001)+0.000001;
            let d=dot(p.xy,center)+p.w-margin;
            if(p.z>0.){front=max(front,-d/p.z);}
            else if(p.z<0.){back=min(back,-d/p.z);}
            else if(d<0.){back=-1.;}
            if(front>=back){break;}
        }
        if(front>0. && front<back){depth=min(depth,front);}
    }
    pyramid[offset(128u)+id.y*128u+id.x]=depth;
}

// One workgroup per destination row. Dispatch boundaries synchronize levels.
@compute @workgroup_size(64)
fn reduce(@builtin(workgroup_id) row:vec3<u32>,@builtin(local_invocation_index) x:u32,
          @builtin(num_workgroups) count:vec3<u32>){
    let w=count.x;
    if(x>=w){return;}
    let stride=w*2u;
    let src=offset(stride)+row.x*2u*stride+x*2u;
    pyramid[offset(w)+row.x*w+x]=max(max(pyramid[src],pyramid[src+1u]),
                                     max(pyramid[src+stride],pyramid[src+stride+1u]));
}

fn hidden(q:Query)->bool{
    if(q.args.z==0u){return false;}
    var lo=vec2<f32>(1.);
    var hi=vec2<f32>(-1.);
    var nearest=1.;
    for(var i=0u;i<8u;i++){
        let side=(vec3<u32>(i)&vec3<u32>(1u,2u,4u))!=vec3<u32>(0u);
        let c=frame.view*vec4<f32>(select(q.lo.xyz,q.hi.xyz,side),1.);
        if(c.w<=0.0001 || c.z<=0.){return false;}
        let p=c.xyz/c.w;
        lo=min(lo,p.xy);
        hi=max(hi,p.xy);
        nearest=min(nearest,p.z);
    }
    // Expand outward at tile boundaries and keep near-equal depths visible.
    let a=vec2<u32>(clamp((lo+1.-0.00001)*64.,vec2<f32>(0.),vec2<f32>(127.)));
    let b=vec2<u32>(clamp((hi+1.+0.00001)*64.,vec2<f32>(0.),vec2<f32>(127.)));
    var l=min(a,b);
    var h=max(a,b);
    var child_lo=l;
    var child_hi=h;
    var w=128u;
    while(max(h.x-l.x,h.y-l.y)>7u){
        child_lo=l;
        child_hi=h;
        l=l/2u;h=h/2u;w=w/2u;
    }
    for(var y=l.y;y<=h.y;y++){
        for(var x=l.x;x<=h.x;x++){
            if(pyramid[offset(w)+y*w+x]+0.00001<nearest){continue;}
            // A hole outside the candidate can spoil a coarse boundary tile.
            // Refine just one level and require every overlapping child to
            // prove occlusion. A failed interior tile already proves visibility
            // cannot be ruled out because its maximum comes from a child.
            if(w==128u){return false;}
            let base=vec2<u32>(x,y)*2u;
            let first=max(child_lo,base);
            let last=min(child_hi,base+1u);
            if(all(last-first==vec2<u32>(1u))){return false;}
            let width=w*2u;
            for(var cy=first.y;cy<=last.y;cy++){
                for(var cx=first.x;cx<=last.x;cx++){
                    if(!(pyramid[offset(width)+cy*width+cx]+0.00001<nearest)){return false;}
                }
            }
        }
    }
    return true;
}
@compute @workgroup_size(64)
fn classify(@builtin(global_invocation_id) id:vec3<u32>){
    if(id.x>=frame.draws){return;}
    let q=queries[id.x];
    commands[id.x]=Draw(q.args.x,select(q.args.y,0u,hidden(q)),0u,0,0u);
}
