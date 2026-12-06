use engine_embedded::environment::ReflectionProbe;
use wgpu::*;

pub struct Cube {
    pub source: Option<ReflectionProbe>,
    pub view: TextureView,
    pub sampler: Sampler,
    pub params: Buffer,
    pub bytes: u32,
}
impl Cube {
    pub fn new(
        device: &Device,
        upload: Option<(&Queue, &ReflectionProbe)>,
    ) -> Result<Self, String> {
        let n = upload.map_or(1, |(_, p)| p.resolution);
        if let Some((_, p)) = upload {
            p.validate()?
        }
        let texture = device.create_texture(&TextureDescriptor {
            label: Some("Filtered reflection"),
            size: Extent3d {
                width: n,
                height: n,
                depth_or_array_layers: 6,
            },
            mip_level_count: n.ilog2() + 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
            view_formats: &[],
        });
        let params = super::uniform(device, "Reflection box", 48);
        if let Some((queue, p)) = upload {
            let mut bytes = (0..p.rgb.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&p.rgb[i..i + 2], 16).unwrap());
            for mip in 0..=n.ilog2() {
                let side = n >> mip;
                let mut rgba = Vec::with_capacity((side * side * 24) as usize);
                for _ in 0..side * side * 6 {
                    rgba.extend(bytes.by_ref().take(3));
                    rgba.push(255);
                }
                queue.write_texture(
                    TexelCopyTextureInfo {
                        texture: &texture,
                        mip_level: mip,
                        origin: Origin3d::ZERO,
                        aspect: TextureAspect::All,
                    },
                    &rgba,
                    TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(side * 4),
                        rows_per_image: Some(side),
                    },
                    Extent3d {
                        width: side,
                        height: side,
                        depth_or_array_layers: 6,
                    },
                );
            }
            let mut data = Vec::new();
            for (xyz, w) in [
                (p.min, p.fade),
                (p.max, p.scale),
                (p.position, n.ilog2() as f32),
            ] {
                data.extend(xyz);
                data.push(w);
            }
            queue.write_buffer(&params, 0, bytemuck::cast_slice(&data));
        }
        let view = texture.create_view(&TextureViewDescriptor {
            dimension: Some(TextureViewDimension::Cube),
            ..Default::default()
        });
        let sampler = device.create_sampler(&SamplerDescriptor {
            mag_filter: FilterMode::Linear,
            min_filter: FilterMode::Linear,
            mipmap_filter: FilterMode::Linear,
            ..Default::default()
        });
        Ok(Self {
            source: upload.map(|(_, p)| p.clone()),
            view,
            sampler,
            params,
            bytes: 8 * (4 * n * n - 1),
        })
    }
}

/// Bind the first texture twice when there is only one probe. The zero uniform
/// prevents a second lookup and avoids allocating another placeholder cube.
pub struct Pair {
    pub first: Cube,
    pub second: Option<Cube>,
    pub disabled: Buffer,
}

impl Pair {
    pub fn empty(device: &Device) -> Self {
        Self {
            first: Cube::new(device, None).expect("empty cube"),
            second: None,
            disabled: super::uniform(device, "Inactive reflection", 48),
        }
    }

    pub fn update(
        &mut self,
        device: &Device,
        queue: &Queue,
        probes: &[ReflectionProbe],
    ) -> Result<bool, String> {
        if probes.len() > 2 {
            return Err("At most two reflection probes".into());
        }
        let primary = self.first.source.as_ref() != probes.first();
        let secondary = self.second.as_ref().and_then(|c| c.source.as_ref()) != probes.get(1);
        if !primary && !secondary {
            return Ok(false);
        }
        for p in probes {
            p.validate()?;
        }
        if primary {
            self.first = Cube::new(device, probes.first().map(|p| (queue, p)))?;
        }
        if secondary {
            self.second = probes
                .get(1)
                .map(|p| Cube::new(device, Some((queue, p))))
                .transpose()?;
        }
        Ok(true)
    }

    pub fn bytes(&self) -> u32 {
        self.first.bytes + self.second.as_ref().map_or(0, |c| c.bytes)
    }
}
