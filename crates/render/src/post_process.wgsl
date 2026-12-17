struct Params {
    // x: enabled (0 or 1), y: exposure_scale, z: tone_map (0..3), w: encode_srgb (0 or 1)
    general: vec4<f32>,
    // x: bloom_enabled (0 or 1), y: threshold, z: soft_knee, w: intensity
    bloom: vec4<f32>,
    // x: fxaa_enabled (0 or 1), y: edge_threshold, z: edge_threshold_min, w: subpixel_quality
    fxaa: vec4<f32>,
    // xy: 1.0 / input_size, z: bloom_radius / bloom_width, w: bloom_radius / bloom_height
    texel: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src_tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var bloom_tex: texture_2d<f32>;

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

fn soft_threshold(rgb: vec3<f32>, threshold: f32, soft_knee: f32) -> vec3<f32> {
    let color = max(rgb, vec3<f32>(0.0));
    let peak = max(color.r, max(color.g, color.b));
    let knee = threshold * soft_knee + 0.00001;
    var soft = peak - threshold + knee;
    soft = clamp(soft, 0.0, 2.0 * knee);
    soft = (soft * soft) / (4.0 * knee);
    let contrib = max(soft, peak - threshold) / max(peak, 0.00001);
    return color * max(contrib, 0.0);
}

@fragment
fn fs_bloom_bright(in: VsOut) -> @location(0) vec4<f32> {
    let half_px = params.texel.xy * 0.5;
    let c0 = max(textureSampleLevel(src_tex, samp, in.uv + vec2<f32>(-half_px.x, -half_px.y), 0.0).rgb, vec3<f32>(0.0));
    let c1 = max(textureSampleLevel(src_tex, samp, in.uv + vec2<f32>(half_px.x, -half_px.y), 0.0).rgb, vec3<f32>(0.0));
    let c2 = max(textureSampleLevel(src_tex, samp, in.uv + vec2<f32>(-half_px.x, half_px.y), 0.0).rgb, vec3<f32>(0.0));
    let c3 = max(textureSampleLevel(src_tex, samp, in.uv + vec2<f32>(half_px.x, half_px.y), 0.0).rgb, vec3<f32>(0.0));
    let avg = (c0 + c1 + c2 + c3) * 0.25 * params.general.y;
    let bright = soft_threshold(avg, params.bloom.y, params.bloom.z);
    return vec4<f32>(bright, 1.0);
}

fn blur_5tap(uv: vec2<f32>, step_uv: vec2<f32>) -> vec4<f32> {
    let w0 = 0.22702703;
    let w1 = 0.31621622;
    let w2 = 0.07027027;
    let o1 = step_uv * 1.38461538;
    let o2 = step_uv * 3.23076923;
    var acc = textureSampleLevel(src_tex, samp, uv, 0.0).rgb * w0;
    acc += (
        textureSampleLevel(src_tex, samp, uv + o1, 0.0).rgb
        + textureSampleLevel(src_tex, samp, uv - o1, 0.0).rgb
    ) * w1;
    acc += (
        textureSampleLevel(src_tex, samp, uv + o2, 0.0).rgb
        + textureSampleLevel(src_tex, samp, uv - o2, 0.0).rgb
    ) * w2;
    return vec4<f32>(max(acc, vec3<f32>(0.0)), 1.0);
}

@fragment
fn fs_bloom_blur_h(in: VsOut) -> @location(0) vec4<f32> {
    return blur_5tap(in.uv, vec2<f32>(params.texel.z, 0.0));
}

@fragment
fn fs_bloom_blur_v(in: VsOut) -> @location(0) vec4<f32> {
    return blur_5tap(in.uv, vec2<f32>(0.0, params.texel.w));
}

fn tone_map(rgb: vec3<f32>, mode: u32) -> vec3<f32> {
    let x = max(rgb, vec3<f32>(0.0));
    if (mode == 1u) {
        return x / (vec3<f32>(1.0) + x);
    }
    if (mode == 2u) {
        let a = 2.51;
        let b = 0.03;
        let c = 2.43;
        let d = 0.59;
        let e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
    }
    if (mode == 3u) {
        let start_compression = 0.76;
        let desaturation = 0.15;
        let min_c = min(x.r, min(x.g, x.b));
        let offset = select(min_c - 6.25 * min_c * min_c, 0.04, min_c >= 0.08);
        var color = x - offset;
        let peak = max(color.r, max(color.g, color.b));
        if (peak < start_compression) {
            return color;
        }
        let d = 1.0 - start_compression;
        let new_peak = 1.0 - d * d / (peak + d - start_compression);
        color *= new_peak / peak;
        let g = 1.0 - 1.0 / (desaturation * (peak - new_peak) + 1.0);
        return mix(color, vec3<f32>(new_peak), g);
    }
    return x;
}

fn encode_srgb(linear_rgb: vec3<f32>) -> vec3<f32> {
    let c = clamp(linear_rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    let low = c * 12.92;
    let high = 1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055;
    return select(high, low, c <= vec3<f32>(0.0031308));
}

fn luma(rgb: vec3<f32>) -> f32 {
    let c = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    return dot(c, vec3<f32>(0.299, 0.587, 0.114));
}

fn shade_rgb(uv: vec2<f32>) -> vec3<f32> {
    let src = max(textureSampleLevel(src_tex, samp, uv, 0.0).rgb, vec3<f32>(0.0));
    var hdr = src * params.general.y;
    if (params.bloom.x > 0.5) {
        let glow = max(textureSampleLevel(bloom_tex, samp, uv, 0.0).rgb, vec3<f32>(0.0));
        hdr += glow * params.bloom.w;
    }
    return tone_map(hdr, u32(params.general.z + 0.5));
}

@fragment
fn fs_composite(in: VsOut) -> @location(0) vec4<f32> {
    let raw = textureSampleLevel(src_tex, samp, in.uv, 0.0);
    if (params.general.x < 0.5) {
        return raw;
    }
    var hdr = max(raw.rgb, vec3<f32>(0.0)) * params.general.y;
    if (params.bloom.x > 0.5) {
        let glow = max(textureSampleLevel(bloom_tex, samp, in.uv, 0.0).rgb, vec3<f32>(0.0));
        hdr += glow * params.bloom.w;
    }
    var rgb = tone_map(hdr, u32(params.general.z + 0.5));

    if (params.fxaa.x > 0.5) {
        let step = params.texel.xy;
        let c_n = shade_rgb(in.uv + vec2<f32>(0.0, -step.y));
        let c_s = shade_rgb(in.uv + vec2<f32>(0.0, step.y));
        let c_w = shade_rgb(in.uv + vec2<f32>(-step.x, 0.0));
        let c_e = shade_rgb(in.uv + vec2<f32>(step.x, 0.0));

        let l_c = luma(rgb);
        let l_n = luma(c_n);
        let l_s = luma(c_s);
        let l_w = luma(c_w);
        let l_e = luma(c_e);

        let l_min = min(l_c, min(min(l_n, l_s), min(l_w, l_e)));
        let l_max = max(l_c, max(max(l_n, l_s), max(l_w, l_e)));
        let contrast = l_max - l_min;

        if (contrast >= max(params.fxaa.z, l_max * params.fxaa.y)) {
            let l_nw = luma(shade_rgb(in.uv + vec2<f32>(-step.x, -step.y)));
            let l_ne = luma(shade_rgb(in.uv + vec2<f32>(step.x, -step.y)));
            let l_sw = luma(shade_rgb(in.uv + vec2<f32>(-step.x, step.y)));
            let l_se = luma(shade_rgb(in.uv + vec2<f32>(step.x, step.y)));

            let l_avg = (2.0 * (l_n + l_s + l_w + l_e) + (l_nw + l_ne + l_sw + l_se)) / 12.0;
            let sub_filter = clamp(abs(l_avg - l_c) / max(contrast, 0.00001), 0.0, 1.0);
            let sub_t = smoothstep(0.0, 1.0, sub_filter);
            let sub_blend = sub_t * sub_t * params.fxaa.w;

            let edge_h = abs(-2.0 * l_w + l_nw + l_sw)
                + abs(-2.0 * l_c + l_n + l_s) * 2.0
                + abs(-2.0 * l_e + l_ne + l_se);
            let edge_v = abs(-2.0 * l_n + l_nw + l_ne)
                + abs(-2.0 * l_c + l_w + l_e) * 2.0
                + abs(-2.0 * l_s + l_sw + l_se);
            let is_horiz = edge_h >= edge_v;

            let l_neg = select(l_w, l_n, is_horiz);
            let l_pos = select(l_e, l_s, is_horiz);
            let c_neg = select(c_w, c_n, is_horiz);
            let c_pos = select(c_e, c_s, is_horiz);
            let g_neg = abs(l_neg - l_c);
            let g_pos = abs(l_pos - l_c);
            let use_neg = g_neg >= g_pos;
            let c_edge = select(c_pos, c_neg, use_neg);
            let l_edge = select(l_pos, l_neg, use_neg);
            let grad_max = max(g_neg, g_pos);

            let normal = select(
                vec2<f32>(select(step.x, -step.x, use_neg), 0.0),
                vec2<f32>(0.0, select(step.y, -step.y, use_neg)),
                is_horiz,
            );
            let tangent = select(vec2<f32>(0.0, step.y), vec2<f32>(step.x, 0.0), is_horiz);
            let edge_uv = in.uv + normal * 0.5;
            let l_mid = 0.5 * (l_c + l_edge);
            let grad_thresh = 0.25 * grad_max;

            var uv_n = edge_uv - tangent;
            var uv_p = edge_uv + tangent;
            var d_neg = 0.0;
            var d_pos = 0.0;
            var done_neg = false;
            var done_pos = false;
            var dist_neg = 1.0;
            var dist_pos = 1.0;

            for (var s = 0u; s < 4u; s += 1u) {
                let inc = select(2.0, 1.0, s < 2u);
                if (!done_neg) {
                    d_neg = luma(shade_rgb(uv_n)) - l_mid;
                    done_neg = abs(d_neg) >= grad_thresh;
                }
                if (!done_pos) {
                    d_pos = luma(shade_rgb(uv_p)) - l_mid;
                    done_pos = abs(d_pos) >= grad_thresh;
                }
                if (done_neg && done_pos) {
                    break;
                }
                if (!done_neg) {
                    uv_n -= tangent * inc;
                    dist_neg += inc;
                }
                if (!done_pos) {
                    uv_p += tangent * inc;
                    dist_pos += inc;
                }
            }

            let neg_closer = dist_neg < dist_pos;
            let d_end = select(d_pos, d_neg, neg_closer);
            let end_found = select(done_pos, done_neg, neg_closer);
            let span = dist_neg + dist_pos;
            let dist_min = min(dist_neg, dist_pos);
            let valid_step = end_found && ((d_end < 0.0) != ((l_c - l_mid) < 0.0));
            let edge_blend = select(0.0, max(0.0, 0.5 - dist_min / span), valid_step);
            let blend = max(edge_blend, sub_blend);
            rgb = mix(rgb, c_edge, blend);
        }
    }

    if (params.general.w > 0.5) {
        rgb = encode_srgb(rgb);
    }
    return vec4<f32>(rgb, raw.a);
}
