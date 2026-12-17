struct LightUniforms {
  ambient: vec4<f32>,
  lights: array<vec4<f32>, 32>,
};

@group(0) @binding(0) var inputTexture: texture_2d<f32>;
@group(0) @binding(1) var inputSampler: sampler;
@group(0) @binding(2) var<uniform> lightData: LightUniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  let x = f32((vertexIndex << 1u) & 2u);
  let y = f32(vertexIndex & 2u);
  var out: VertexOutput;
  out.position = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(x, y);
  return out;
}

@fragment
fn fs(input: VertexOutput) -> @location(0) vec4<f32> {
  let src = textureSample(inputTexture, inputSampler, input.uv);
  let count = min(u32(max(lightData.ambient.w, 0.0) + 0.5), 32u);
  var lightSum = 0.0;
  for (var i: u32 = 0u; i < count; i = i + 1u) {
    let light = lightData.lights[i];
    let d = distance(input.uv, light.xy);
    let t = clamp(1.0 - d / max(light.z, 1e-6), 0.0, 1.0);
    lightSum = lightSum + t * t * light.w;
  }
  return vec4<f32>(src.rgb * (lightData.ambient.rgb + vec3<f32>(lightSum)), src.a);
}
