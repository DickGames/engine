use wgpu::*;

pub(super) struct Depth {
    pub view: TextureView,
    pipeline: ComputePipeline,
    group: BindGroup,
}

impl Depth {
    pub fn new(device: &Device, view: &TextureView, pyramid: &Buffer) -> Self {
        let mut source = include_str!("depth.wgsl").to_owned();
        if view.texture().sample_count() == 1 {
            // textureLoad's final argument is mip zero for single-sampled depth.
            source = source
                .replace("texture_depth_multisampled_2d", "texture_depth_2d")
                .replace("textureNumSamples(depth)", "1u");
        }
        let label = Some("Hi-Z from current depth");
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label,
            source: ShaderSource::Wgsl(source.into()),
        });
        let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
            label,
            layout: None,
            module: &shader,
            entry_point: Some("merge"),
            compilation_options: Default::default(),
            cache: None,
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: BindingResource::TextureView(view),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: pyramid.as_entire_binding(),
                },
            ],
        });
        Self {
            view: view.clone(),
            pipeline,
            group,
        }
    }
    pub fn merge(&self, pass: &mut ComputePass<'_>) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.dispatch_workgroups(16, 16, 1);
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
#[ignore = "requires a compute-capable GPU"]
fn live_triangle_depth() {
    use super::{HiZ, Query};
    use glam::Mat4;
    let instance = Instance::default();
    let crate::gpu::GraphicsDevice {
        adapter,
        device,
        queue,
        ..
    } = pollster::block_on(crate::gpu::GraphicsDevice::open_with_hiz(
        &instance,
        None,
        PowerPreference::LowPower,
    ))
    .unwrap();
    let mut hiz = HiZ::new(&adapter, &device).unwrap();
    let shader = device.create_shader_module(ShaderModuleDescriptor {
        label: None,
        source: ShaderSource::Wgsl(
            r#"
        @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{
            let xy=array(vec2(-1.,1.),vec2(1.,1.),vec2(-1.,-1.));
            return vec4(xy[i],0.3,1.);
        }
        @fragment fn fs(@builtin(position) p:vec4<f32>)->@builtin(sample_mask) u32 {
            if(all(vec2<u32>(p.xy)==vec2<u32>(50,20))){discard;}
            // Leave one sample clear only for MSAA.
            return select(15u,7u,all(vec2<u32>(p.xy)==vec2<u32>(74,20)));
        }"#
            .into(),
        ),
    });
    let format = TextureFormat::Depth24Plus;
    for count in [1, 4] {
        let depth = device
            .create_texture(&TextureDescriptor {
                label: None,
                size: Extent3d {
                    width: 151,
                    height: 113,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: count,
                dimension: TextureDimension::D2,
                format,
                usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default());
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: None,
            layout: None,
            vertex: VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[],
            }),
            primitive: Default::default(),
            multisample: MultisampleState {
                count,
                ..Default::default()
            },
            depth_stencil: Some(DepthStencilState {
                format,
                depth_write_enabled: true,
                depth_compare: CompareFunction::Less,
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multiview: None,
            cache: None,
        });
        hiz.set_depth(Some(&depth));
        for (x, y, z, hidden) in [
            (24., 20., 0.8, true),       // behind the triangle
            (24., 20., 0.1, false),      // in front
            (110., 90., 0.8, false),     // outside the sloping edge
            (50., 20., 0.8, false),      // one discarded pixel
            (74., 20., 0.8, count == 1), // one missing sample
        ] {
            assert!(hiz.begin(Mat4::IDENTITY, &[]));
            let p = [
                (x + 0.5) * 2. / 151. - 1.,
                1. - (y + 0.5) * 2. / 113.,
                z,
                0.,
            ];
            hiz.queries.push(Query {
                lo: p,
                hi: p,
                args: [3, 1, 1, 0],
            });
            hiz.countdown = 0;
            let mut enc = device.create_command_encoder(&Default::default());
            {
                let mut pass = enc.begin_render_pass(&RenderPassDescriptor {
                    label: None,
                    color_attachments: &[],
                    depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                        view: &depth,
                        depth_ops: Some(Operations {
                            load: LoadOp::Clear(1.),
                            store: StoreOp::Store,
                        }),
                        stencil_ops: None,
                    }),
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                pass.set_pipeline(&pipeline);
                pass.draw(0..3, 0..1);
            }
            assert!(hiz.encode(&queue, &mut enc, Mat4::IDENTITY));
            queue.submit([enc.finish()]);
            hiz.after_submit();
            device.poll(PollType::Wait).unwrap();
            assert_eq!(
                hiz.sample(),
                [hidden as u32, hidden as u32, 1],
                "samples={count} point={p:?}"
            );
        }
    }
}
