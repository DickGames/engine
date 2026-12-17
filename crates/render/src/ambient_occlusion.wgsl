struct Params {
    // Inverse camera projection matrix (clip space 0..1 depth -> view space).
    inv_proj: mat4x4<f32>,
    // x: enabled (0 or 1), y: radius, z: bias, w: strength
    ssao: vec4<f32>,
    // xy: 1.0 / size, zw: size
    texel: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var depth_tex: texture_depth_2d;
@group(0) @binding(2) var depth_samp: sampler;

const FAR_DEPTH: f32 = 0.99999;
const SAMPLE_COUNT: u32 = 12u;
const GOLDEN_ANGLE: f32 = 2.39996323;
const TWO_PI: f32 = 6.28318531;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) idx: u32) -> VsOut {
    let x = f32((idx << 1u) & 2u) * 2.0 - 1.0;
    let y = 1.0 - f32(idx & 2u) * 2.0;
    var out: VsOut;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
    return out;
}

fn in_bounds(uv: vec2<f32>) -> bool {
    return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
}

fn read_depth(uv: vec2<f32>) -> f32 {
    return textureSampleLevel(depth_tex, depth_samp, uv, 0);
}

fn unproject_clip(uv: vec2<f32>, depth: f32) -> vec4<f32> {
    let clip = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
    return params.inv_proj * clip;
}

fn unproject_view(uv: vec2<f32>, depth: f32) -> vec3<f32> {
    let h = unproject_clip(uv, depth);
    let safe_w = select(h.w, 1.0, abs(h.w) < 1e-6);
    return h.xyz / safe_w;
}

fn reconstruct_normal(uv: vec2<f32>, p: vec3<f32>) -> vec3<f32> {
    let dx = vec2<f32>(params.texel.x, 0.0);
    let dy = vec2<f32>(0.0, params.texel.y);

    let uv_l = uv - dx;
    let uv_r = uv + dx;
    let uv_u = uv - dy;
    let uv_d = uv + dy;

    var has_l = false;
    var has_r = false;
    var has_u = false;
    var has_d = false;
    var dl = vec3<f32>(0.0);
    var dr = vec3<f32>(0.0);
    var du = vec3<f32>(0.0);
    var dd = vec3<f32>(0.0);

    if (in_bounds(uv_l)) {
        let z_l = read_depth(uv_l);
        if (z_l < FAR_DEPTH) {
            dl = p - unproject_view(uv_l, z_l);
            has_l = true;
        }
    }
    if (in_bounds(uv_r)) {
        let z_r = read_depth(uv_r);
        if (z_r < FAR_DEPTH) {
            dr = unproject_view(uv_r, z_r) - p;
            has_r = true;
        }
    }
    if (in_bounds(uv_u)) {
        let z_u = read_depth(uv_u);
        if (z_u < FAR_DEPTH) {
            du = unproject_view(uv_u, z_u) - p;
            has_u = true;
        }
    }
    if (in_bounds(uv_d)) {
        let z_d = read_depth(uv_d);
        if (z_d < FAR_DEPTH) {
            dd = p - unproject_view(uv_d, z_d);
            has_d = true;
        }
    }

    var tx = vec3<f32>(1.0, 0.0, 0.0);
    if (has_l && has_r) {
        tx = select(dr, dl, abs(dl.z) < abs(dr.z));
    } else if (has_r) {
        tx = dr;
    } else if (has_l) {
        tx = dl;
    }

    var ty = vec3<f32>(0.0, 1.0, 0.0);
    if (has_u && has_d) {
        ty = select(dd, du, abs(du.z) < abs(dd.z));
    } else if (has_u) {
        ty = du;
    } else if (has_d) {
        ty = dd;
    }

    let raw = cross(tx, ty);
    let len_sq = dot(raw, raw);
    if (len_sq < 1e-12) {
        return vec3<f32>(0.0, 0.0, 1.0);
    }
    var n = raw * inverseSqrt(len_sq);
    if (n.z < 0.0) {
        n = -n;
    }
    return n;
}

fn hash_angle(pixel: vec2<f32>) -> f32 {
    let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
    return fract(magic.z * fract(dot(pixel, magic.xy))) * TWO_PI;
}

@fragment
fn fs_ssao(in: VsOut) -> @location(0) vec4<f32> {
    if (params.ssao.x < 0.5 || params.ssao.w <= 0.0) {
        return vec4<f32>(1.0, 1.0, 1.0, 1.0);
    }

    let depth = read_depth(in.uv);
    if (depth >= FAR_DEPTH) {
        return vec4<f32>(1.0, 1.0, 1.0, 1.0);
    }

    let center_h = unproject_clip(in.uv, depth);
    let safe_w = select(center_h.w, 1.0, abs(center_h.w) < 1e-6);
    let p = center_h.xyz / safe_w;
    let n = reconstruct_normal(in.uv, p);

    let radius = params.ssao.y;
    let bias = params.ssao.z;
    let strength = params.ssao.w;

    let scale_x = max(length(params.inv_proj[0].xyz), 1e-6);
    let scale_y = max(length(params.inv_proj[1].xyz), 1e-6);
    let abs_w = abs(safe_w);
    let uv_radius = min(
        vec2<f32>(
            radius * abs_w / (2.0 * scale_x),
            radius * abs_w / (2.0 * scale_y),
        ),
        vec2<f32>(0.25, 0.25),
    );

    let base_angle = hash_angle(floor(in.pos.xy));
    var occlusion = 0.0;
    var valid_samples = 0.0;

    for (var i = 0u; i < SAMPLE_COUNT; i += 1u) {
        let angle = f32(i) * GOLDEN_ANGLE + base_angle;
        let frac = (f32(i) + 0.5) / f32(SAMPLE_COUNT);
        let dir = vec2<f32>(cos(angle), sin(angle));
        let sample_uv = in.uv + dir * (frac * uv_radius);

        if (!in_bounds(sample_uv)) {
            continue;
        }

        valid_samples += 1.0;
        let d = read_depth(sample_uv);
        if (d >= FAR_DEPTH) {
            continue;
        }

        let q = unproject_view(sample_uv, d);
        let v = q - p;
        let dist_sq = dot(v, v);
        if (dist_sq < 1e-8) {
            continue;
        }
        let dist = sqrt(dist_sq);
        if (dist >= radius) {
            continue;
        }

        let height = dot(n, v) - bias;
        if (height > 0.0) {
            let range_falloff = 1.0 - dist / radius;
            occlusion += (height / dist) * range_falloff;
        }
    }

    let mean_occ = select(0.0, occlusion / valid_samples, valid_samples > 0.0);
    let ao = clamp(1.0 - mean_occ * strength, 0.0, 1.0);
    return vec4<f32>(ao, ao, ao, 1.0);
}
