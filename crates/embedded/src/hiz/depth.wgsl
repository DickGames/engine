// The original depth attachment already accounts for clipping, discard,
// selected LOD, animation and the hardware's exact coverage sample positions.
// A tile that touches a clear sample cannot prove complete occlusion.
@group(0) @binding(0) var depth: texture_depth_multisampled_2d;
@group(0) @binding(1) var<storage,read_write> pyramid: array<f32>;

@compute @workgroup_size(8,8)
fn merge(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(depth);
    // The pyramid uses bottom-up NDC. Pixel footprints that cross a tile
    // boundary participate in BOTH tiles, including odd and tiny viewports.
    let tile = vec2<u32>(id.x,127u-id.y);
    let lo = tile*size/128u;
    let hi = ((tile+1u)*size+127u)/128u;
    let index = (128u*128u-1u)/3u + id.y*128u + id.x;
    let previous = pyramid[index];
    var farthest = 0.;
    for(var y=lo.y;y<hi.y;y++){
        for(var x=lo.x;x<hi.x;x++){
            for(var s=0u;s<textureNumSamples(depth);s++){
                farthest=max(farthest,textureLoad(depth,vec2<i32>(i32(x),i32(y)),i32(s)));
                if(farthest>=previous){return;}
            }
        }
    }
    pyramid[index]=farthest;
}
