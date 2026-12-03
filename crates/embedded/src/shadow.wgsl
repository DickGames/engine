// Integrate a separable 3x3 tent using four bilinear comparison samples.
fn filtered_shadow(map: texture_depth_2d, comparison: sampler_comparison,
                   uv: vec2<f32>, reference: f32) -> f32 {
    let size = vec2<f32>(textureDimensions(map, 0));
    let texel = uv * size - 0.5;
    let phase = fract(texel);
    let left = 3.0 - 2.0 * phase;
    let right = 1.0 + 2.0 * phase;
    let center = floor(texel) + 0.5;
    let a = (center - 1.0 + (2.0 - phase) / left) / size;
    let b = (center + 1.0 + phase / right) / size;
    return (left.x * left.y * textureSampleCompareLevel(map, comparison, a, reference)
        + right.x * left.y * textureSampleCompareLevel(map, comparison, vec2<f32>(b.x, a.y), reference)
        + left.x * right.y * textureSampleCompareLevel(map, comparison, vec2<f32>(a.x, b.y), reference)
        + right.x * right.y * textureSampleCompareLevel(map, comparison, b, reference)) / 16.0;
}
