// Classification is per cell. Compact in original order, including equal-depth
// surfaces. Each lane owns disjoint words, so the pass needs no atomics, global
// prefix scratch, indirect first-instance feature, or visibility readback.
@group(0) @binding(0) var<storage,read> visibility:array<u32>;
@group(0) @binding(1) var<storage,read> source:array<u32>;
@group(0) @binding(2) var<storage,read_write> output_words:array<u32>;
@group(0) @binding(3) var<storage,read_write> plan:array<u32>;

@compute @workgroup_size(64)
fn compact(@builtin(workgroup_id) group:vec3<u32>, @builtin(num_workgroups) groups:vec3<u32>, @builtin(local_invocation_index) lane:u32){
    let header=groups.x*5u+group.x*6u;
    let first=plan[header];
    let end=plan[header+1u];
    let base=plan[header+2u];
    let stride=plan[header+3u];
    let slot=plan[header+4u];
    let lengths=plan[header+5u];
    let thread=group.y*64u+lane;
    var src=base;
    var emitted=0u;
    for(var q=first;q<end;q++){
        let count=plan[lengths+q-first];
        if(visibility[q*5u+1u]!=0u){
            let dst=base+emitted*stride;
            for(var i=thread;i<count*stride;i+=groups.y*64u){
                output_words[dst+i]=source[src+i];
            }
            emitted+=count;
        }
        src+=count*stride;
    }
    if(thread==0u){plan[group.x*5u+slot]=emitted;}
}
