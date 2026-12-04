use super::*;
use crate::gpu::GraphicsDevice;

#[test]
#[ignore = "requires a graphics adapter"]
fn restored_depth_occludes_only_the_farther_actor_pixels() {
    let GraphicsDevice {
        adapter,
        device,
        queue,
        ..
    } = pollster::block_on(GraphicsDevice::open(
        &Instance::default(),
        None,
        PowerPreference::LowPower,
    ))
    .unwrap();
    for (samples, packed) in [(1, false), (1, true), (4, false)] {
        let format = TextureFormat::Rgba8Unorm;
        let mut layer = StaticLayer::new(&adapter, format, samples, 1024);
        if !layer.supported {
            continue;
        }
        // Also exercise WebGL's two-output path on native adapters.
        layer.packed = packed;
        let size = Extent3d {
            width: 2,
            height: 1,
            depth_or_array_layers: 1,
        };
        let target = |format, sample_count, extra| {
            device
                .create_texture(&TextureDescriptor {
                    label: None,
                    size,
                    mip_level_count: 1,
                    sample_count,
                    dimension: TextureDimension::D2,
                    format,
                    usage: TextureUsages::RENDER_ATTACHMENT | extra,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        let output = target(format, 1, TextureUsages::COPY_SRC);
        let targets = MainTargets {
            color: (samples > 1).then(|| target(format, samples, TextureUsages::empty())),
            depth: target(TextureFormat::Depth24Plus, samples, TextureUsages::empty()),
            samples,
            sample_depth: false,
        };
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: None,
            source: ShaderSource::Wgsl(
                format!(
                    "{PACK_DEPTH_WGSL}{}",
                    r#"
            @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{
                return vec4<f32>(f32(i & 1u)*4.-1.,f32(i & 2u)*2.-1.,0.25,1.);
            }
            @fragment fn red()->@location(0) vec4<f32>{return vec4<f32>(1.,0.,0.,1.);}
            @fragment fn packed_red(@builtin(position) p:vec4<f32>)->LayerOutput{
                return pack_layer(vec4<f32>(1.,0.,0.,1.),p.z);
            }
            struct Actor { @location(0) rgb:vec4<f32>, @builtin(frag_depth) depth:f32 }
            @fragment fn green()->Actor{return Actor(vec4<f32>(0.,1.,0.,1.),0.5);}
            "#
                )
                .into(),
            ),
        });
        let make = |entry, n| {
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: None,
                layout: None,
                vertex: VertexState {
                    module: &module,
                    entry_point: Some("vs"),
                    buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(FragmentState {
                    module: &module,
                    entry_point: Some(entry),
                    targets: &[Some(format.into()), Some(format.into())][..n],
                    compilation_options: Default::default(),
                }),
                primitive: Default::default(),
                depth_stencil: Some(DepthStencilState {
                    format: TextureFormat::Depth24Plus,
                    depth_write_enabled: true,
                    depth_compare: CompareFunction::Less,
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
        };
        let red = if packed {
            make("packed_red", 2)
        } else {
            make("red", 1)
        };
        let green = make("green", 1);
        let mut enc = device.create_command_encoder(&Default::default());
        for i in 0..8 {
            let cached = layer.prepare(
                &device,
                &mut enc,
                &targets,
                Color::BLACK,
                Some(1),
                |pass, _| {
                    pass.set_pipeline(&red);
                    pass.set_scissor_rect(0, 0, 1, 1);
                    pass.draw(0..3, 0..1);
                },
            );
            assert_eq!(cached, i >= 6);
            if cached {
                let mut pass = MainTargets::main_pass(
                    &mut enc,
                    targets.color.as_ref().unwrap_or(&output),
                    &targets.depth,
                    targets.color.as_ref().map(|_| &output),
                    Color::BLACK,
                    false,
                    false,
                );
                layer.restore(&mut pass);
                pass.set_pipeline(&green);
                pass.draw(0..3, 0..1);
            }
        }
        assert_eq!(layer.stats(), [0, 1, 1, 1]);
        let read = device.create_buffer(&BufferDescriptor {
            label: None,
            size: 256,
            usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        enc.copy_texture_to_buffer(
            output.texture().as_image_copy(),
            TexelCopyBufferInfo {
                buffer: &read,
                layout: TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(256),
                    rows_per_image: None,
                },
            },
            size,
        );
        queue.submit([enc.finish()]);
        read.slice(..).map_async(MapMode::Read, |r| r.unwrap());
        device.poll(PollType::Wait).unwrap();
        assert_eq!(
            &read.slice(..).get_mapped_range()[..8],
            &[255, 0, 0, 255, 0, 255, 0, 255],
            "samples={samples}, packed={packed}"
        );

        // Switching from forced reuse to an empty automatic workload must
        // release both attachments even though the scene key did not change.
        layer.adaptive = true;
        let mut enc = device.create_command_encoder(&Default::default());
        assert!(!layer.prepare(
            &device,
            &mut enc,
            &targets,
            Color::BLACK,
            Some(1),
            |_, _| panic!()
        ));
        assert_eq!(layer.policy_stats(), [0, 2, 0, 0, 0, 0]);
        assert_eq!(layer.bytes(), 0);

        layer.set_work(StaticWork {
            static_triangles: 80_000,
            ..Default::default()
        });
        assert!(layer.prepare(
            &device,
            &mut enc,
            &targets,
            Color::BLACK,
            Some(1),
            |_, _| {}
        ));
        assert_eq!(layer.policy_stats()[1], 3);
        assert!(layer.bytes() > 0);
        // Camera motion never restores stale pixels, including in forced mode.
        layer.adaptive = false;
        assert!(!layer.prepare(
            &device,
            &mut enc,
            &targets,
            Color::BLACK,
            Some(2),
            |_, _| panic!()
        ));
        assert_eq!(&layer.policy_stats()[..2], &[2, 1]);
        assert_eq!(layer.bytes(), 0);
        layer.enabled = false;
        assert!(!layer.prepare(
            &device,
            &mut enc,
            &targets,
            Color::BLACK,
            Some(2),
            |_, _| panic!()
        ));
        assert_eq!(&layer.policy_stats()[..2], &[1, 0]);
    }
}
