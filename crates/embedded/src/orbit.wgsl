// Multiply scenery coverage by this value before the host's dither test.
// The floor, space behind the subject and scenery outside the cone stay solid.
fn orbit_coverage(p: vec3<f32>, eye: vec3<f32>, reveal: vec4<f32>) -> f32 {
    let r = reveal.w;
    let arm = eye - reveal.xyz;
    if (r <= 0. || dot(arm,arm) < 0.0001) { return 1.; }
    let axis = normalize(arm);
    let delta = p - reveal.xyz;
    let z = dot(delta,axis);
    let edge = r + 0.80*z - length(delta-axis*z);
    let open = smoothstep(0.08*r,0.23*r,z)
        * smoothstep(-0.78*r,-0.72*r,delta.y)
        * smoothstep(-0.22*r,0.,edge);
    return 1. - open;
}
