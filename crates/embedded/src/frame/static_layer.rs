//! Reuse opaque scenery while the camera, lighting and visible content are unchanged.
//! Draw all animation and transparent surfaces after restore, with ordinary depth tests.
use super::{MainTargets, StaticWork};
use wgpu::*;

/// WebGL has no texelFetch on shadow samplers. Its capture fragment writes this
/// second RGBA8 attachment instead. White clears to far depth. Preserve all 24
/// depth bits (including close contacts) without requiring float render targets.
pub const PACK_DEPTH_WGSL: &str = r#"
struct LayerOutput {
    @location(0) color: vec4<f32>,
    @location(1) depth: vec4<f32>,
}
fn pack_layer(color: vec4<f32>, depth: f32) -> LayerOutput {
    let z = u32(round(clamp(depth,0.,1.) * 16777215.));
    let rgb = vec3<u32>(z >> 16u, (z >> 8u) & 255u, z & 255u);
    return LayerOutput(color, vec4<f32>(vec3<f32>(rgb) / 255., 1.));
}
"#;

#[derive(Clone, Copy, PartialEq)]
struct Size(u32, u32, u32);

impl Size {
    fn bytes(self) -> u64 {
        u64::from(self.0) * u64::from(self.1) * u64::from(self.2) * 8
    }
}

struct Images {
    size: Size,
    color: TextureView,
    depth: TextureView,
    bind: BindGroup,
}

struct Stability<K> {
    key: Option<K>,
    frames: u32,
}
impl<K: PartialEq> Stability<K> {
    fn observe(&mut self, key: Option<K>) -> bool {
        if key.is_none() || self.key != key {
            self.key = key;
            self.frames = 0;
            return false;
        }
        self.frames = self.frames.saturating_add(1);
        self.frames >= 6
    }
}

/// One cache per surface format and sample count. Supply an exact comparable
/// key covering every static draw input. Invalidate after external writes
/// (e.g. a shadow map update). Pass None to bypass and release attachments.
pub struct StaticLayer<K> {
    pub enabled: bool,
    /// Opt in by supplying the previous unsplit main pass via set_work.
    /// Existing hosts without workload counters retain unconditional caching.
    pub adaptive: bool,
    work: StaticWork,
    decision: u32,
    packed: bool,
    supported: bool,
    format: TextureFormat,
    samples: u32,
    budget: u64,
    stability: Stability<K>,
    pipeline: Option<RenderPipeline>,
    images: Option<Images>,
    valid: bool,
    stats: [u32; 4],
}

impl<K: PartialEq> StaticLayer<K> {
    pub fn new(adapter: &Adapter, format: TextureFormat, samples: u32, budget_bytes: u64) -> Self {
        let packed = adapter.get_info().backend == Backend::Gl;
        let supported = matches!(
            format,
            TextureFormat::Rgba8Unorm
                | TextureFormat::Rgba8UnormSrgb
                | TextureFormat::Bgra8Unorm
                | TextureFormat::Bgra8UnormSrgb
        ) && (samples == 1
            || (!packed
                && adapter
                    .get_downlevel_capabilities()
                    .flags
                    .contains(DownlevelFlags::MULTISAMPLED_SHADING)))
            && [format, TextureFormat::Depth24Plus].into_iter().all(|f| {
                let caps = adapter.get_texture_format_features(f);
                caps.flags.sample_count_supported(samples)
                    && caps
                        .allowed_usages
                        .contains(TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT)
            });
        Self {
            enabled: true,
            adaptive: false,
            work: StaticWork::default(),
            decision: 0,
            packed,
            supported,
            format,
            samples,
            budget: budget_bytes,
            stability: Stability {
                key: None,
                frames: 0,
            },
            pipeline: None,
            images: None,
            valid: false,
            stats: [0; 4],
        }
    }

    /// Last capture passes, last fullscreen draws, total captures, total hits.
    pub fn stats(&self) -> [u32; 4] {
        self.stats
    }
    pub fn bytes(&self) -> u64 {
        self.images.as_ref().map_or(0, |i| i.size.bytes())
    }
    /// Supply the last complete view, not the dynamic-only pass on a cache hit.
    pub fn set_work(&mut self, work: StaticWork) {
        self.work = work;
    }

    /// Mode (auto, disabled, forced), decision (bypass, settling, low benefit,
    /// caching), then static/dynamic triangles and eliminated/remaining draws.
    pub fn policy_stats(&self) -> [u32; 6] {
        [
            if !self.enabled {
                1
            } else if self.adaptive {
                0
            } else {
                2
            },
            self.decision,
            self.work.static_triangles,
            self.work.dynamic_triangles,
            self.work.static_draws,
            self.work.dynamic_draws,
        ]
    }

    pub fn invalidate(&mut self) {
        self.decision = 0;
        self.valid = false;
        self.stability.observe(None);
    }

    /// Call before opening the main pass. The callback binds the game's
    /// opaque pipeline (second Rgba8Unorm output via PACK_DEPTH_WGSL if
    /// packed) and draws only static objects. On true, call restore at the
    /// start of the main pass, then draw only dynamic content.
    pub fn prepare(
        &mut self,
        device: &Device,
        enc: &mut CommandEncoder,
        targets: &MainTargets,
        clear: Color,
        key: Option<K>,
        draw: impl FnOnce(&mut RenderPass<'_>, bool),
    ) -> bool {
        self.stats[..2].fill(0);
        let extent = targets.depth.texture().size();
        let size = Size(extent.width, extent.height, targets.samples);
        if !self.enabled
            || !self.supported
            || key.is_none()
            || targets.samples != self.samples
            || size.bytes() > self.budget
        {
            self.images = None;
            self.invalidate();
            return false;
        }
        if self.images.as_ref().is_some_and(|i| i.size != size) {
            self.images = None;
            self.invalidate();
        }
        if !self.stability.observe(key) {
            self.decision = 1;
            self.valid = false;
            // Do not keep a large inactive layer while walking indefinitely.
            self.images = None;
            return false;
        }
        if self.adaptive && !self.work.worth_caching(size.0, size.1, size.2) {
            self.decision = 2;
            self.images = None;
            self.valid = false;
            return false;
        }
        self.decision = 3;
        if self.valid {
            self.stats[3] = self.stats[3].saturating_add(1);
            return true;
        }
        let pipeline = self
            .pipeline
            .get_or_insert_with(|| pipeline(device, self.format, self.samples, self.packed));
        let images = self.images.get_or_insert_with(|| {
            let texture = |format| {
                device
                    .create_texture(&TextureDescriptor {
                        label: Some("Static scene"),
                        size: extent,
                        mip_level_count: 1,
                        sample_count: size.2,
                        dimension: TextureDimension::D2,
                        format,
                        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING,
                        view_formats: &[],
                    })
                    .create_view(&Default::default())
            };
            let color = texture(self.format);
            let depth = texture(if self.packed {
                TextureFormat::Rgba8Unorm
            } else {
                TextureFormat::Depth24Plus
            });
            let bind = device.create_bind_group(&BindGroupDescriptor {
                label: Some("Static scene"),
                layout: &pipeline.get_bind_group_layout(0),
                entries: &[
                    BindGroupEntry {
                        binding: 0,
                        resource: BindingResource::TextureView(&color),
                    },
                    BindGroupEntry {
                        binding: 1,
                        resource: BindingResource::TextureView(&depth),
                    },
                ],
            });
            Images {
                size,
                color,
                depth,
                bind,
            }
        });
        let attachment = |view, clear| {
            Some(RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Clear(clear),
                    store: StoreOp::Store,
                },
            })
        };
        let colors = [
            attachment(&images.color, clear),
            attachment(&images.depth, Color::WHITE),
        ];
        let mut pass = enc.begin_render_pass(&RenderPassDescriptor {
            label: Some("Capture static scene"),
            color_attachments: &colors[..if self.packed { 2 } else { 1 }],
            depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                view: if self.packed {
                    &targets.depth
                } else {
                    &images.depth
                },
                depth_ops: Some(Operations {
                    load: LoadOp::Clear(1.),
                    store: if self.packed {
                        StoreOp::Discard
                    } else {
                        StoreOp::Store
                    },
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        draw(&mut pass, self.packed);
        self.valid = true;
        self.stats[0] = 1;
        self.stats[2] = self.stats[2].saturating_add(1);
        true
    }

    pub fn restore(&mut self, pass: &mut RenderPass<'_>) {
        assert!(self.valid, "prepare must succeed before restore");
        pass.set_pipeline(self.pipeline.as_ref().unwrap());
        pass.set_bind_group(0, &self.images.as_ref().unwrap().bind, &[]);
        pass.draw(0..3, 0..1);
        self.stats[1] = 1;
    }
}

fn pipeline(device: &Device, format: TextureFormat, samples: u32, packed: bool) -> RenderPipeline {
    let (textures, param, index, depth) = if packed {
        (
            "texture_2d<f32>; @group(0) @binding(1) var z:texture_2d<f32>",
            "",
            "0",
            "dot(round(textureLoad(z,p,0).rgb*255.),vec3<f32>(65536.,256.,1.))/16777215.",
        )
    } else if samples > 1 {
        ("texture_multisampled_2d<f32>; @group(0) @binding(1) var z:texture_depth_multisampled_2d",", @builtin(sample_index) s:u32","i32(s)","textureLoad(z,p,i32(s))")
    } else {
        (
            "texture_2d<f32>; @group(0) @binding(1) var z:texture_depth_2d",
            "",
            "0",
            "textureLoad(z,p,0)",
        )
    };
    let source = format!(
        r#"
        @group(0) @binding(0) var color:{textures};
        @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{{
            return vec4<f32>(f32(i & 1u)*4.-1.,f32(i & 2u)*2.-1.,0.,1.);
        }}
        struct Pixel {{ @location(0) rgb:vec4<f32>, @builtin(frag_depth) depth:f32 }}
        @fragment fn fs(@builtin(position) pos:vec4<f32>{param})->Pixel{{
            let p=vec2<i32>(pos.xy);
            return Pixel(textureLoad(color,p,{index}),{depth});
        }}
    "#
    );
    let module = device.create_shader_module(ShaderModuleDescriptor {
        label: Some("Restore static color and depth"),
        source: ShaderSource::Wgsl(source.into()),
    });
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some("Restore static scene"),
        layout: None,
        vertex: VertexState {
            module: &module,
            entry_point: Some("vs"),
            buffers: &[],
            compilation_options: Default::default(),
        },
        fragment: Some(FragmentState {
            module: &module,
            entry_point: Some("fs"),
            targets: &[Some(format.into())],
            compilation_options: Default::default(),
        }),
        primitive: PrimitiveState::default(),
        depth_stencil: Some(DepthStencilState {
            format: TextureFormat::Depth24Plus,
            depth_write_enabled: true,
            depth_compare: CompareFunction::Always,
            stencil: Default::default(),
            bias: Default::default(),
        }),
        multisample: MultisampleState {
            count: samples,
            ..Default::default()
        },
        multiview: None,
        cache: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changes_and_bypass_restart_warmup() {
        let mut s = Stability {
            key: None,
            frames: 0,
        };
        for _ in 0..6 {
            assert!(!s.observe(Some(1)));
        }
        assert!(s.observe(Some(1)));
        assert!(!s.observe(Some(2)));
        assert!(!s.observe(None));
        assert!(!s.observe(Some(1)));
        assert_eq!(Size(1920, 1080, 4).bytes(), 66_355_200);
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "static_layer_test.rs"]
mod gpu_test;
