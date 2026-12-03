//! Upload ordinary glTF images a mip at a time. Only the preceding reduction is retained.
use crate::asset::Image;
use gltf::texture::{MagFilter, MinFilter, WrappingMode};
use std::borrow::Cow;
use std::sync::OnceLock;
use wgpu::*;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Sampling {
    u: AddressMode,
    v: AddressMode,
    mag: FilterMode,
    min: FilterMode,
    mip: FilterMode,
    pub use_mips: bool,
}
impl Sampling {
    pub fn from_gltf(s: gltf::texture::Sampler<'_>) -> Self {
        let wrap = |mode| match mode {
            WrappingMode::ClampToEdge => AddressMode::ClampToEdge,
            WrappingMode::Repeat => AddressMode::Repeat,
            WrappingMode::MirroredRepeat => AddressMode::MirrorRepeat,
        };
        let min = s.min_filter().unwrap_or(MinFilter::LinearMipmapLinear);
        Self {
            u: wrap(s.wrap_s()),
            v: wrap(s.wrap_t()),
            mag: if s.mag_filter() == Some(MagFilter::Nearest) {
                FilterMode::Nearest
            } else {
                FilterMode::Linear
            },
            min: match min {
                MinFilter::Nearest
                | MinFilter::NearestMipmapLinear
                | MinFilter::NearestMipmapNearest => FilterMode::Nearest,
                _ => FilterMode::Linear,
            },
            mip: match min {
                MinFilter::NearestMipmapLinear | MinFilter::LinearMipmapLinear => {
                    FilterMode::Linear
                }
                _ => FilterMode::Nearest,
            },
            use_mips: !matches!(min, MinFilter::Linear | MinFilter::Nearest),
        }
    }
    pub fn create(self, device: &Device) -> Sampler {
        device.create_sampler(&SamplerDescriptor {
            label: Some("glTF sampler"),
            address_mode_u: self.u,
            address_mode_v: self.v,
            mag_filter: self.mag,
            min_filter: self.min,
            mipmap_filter: self.mip,
            lod_max_clamp: if self.use_mips { 32. } else { 0. },
            ..Default::default()
        })
    }
}
#[derive(Clone, Copy)]
pub struct Map {
    pub image: usize,
    pub sampling: Sampling,
}
impl Map {
    pub fn from_gltf(t: gltf::Texture<'_>) -> Self {
        Self {
            image: t.source().index(),
            sampling: Sampling::from_gltf(t.sampler()),
        }
    }
}

fn reduced(src: &[u8], w: u32, h: u32, nw: u32, nh: u32, srgb: bool) -> Vec<u8> {
    static LINEAR: OnceLock<[f32; 256]> = OnceLock::new();
    let linear = LINEAR.get_or_init(|| {
        std::array::from_fn(|i| {
            let v = i as f32 / 255.;
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        })
    });
    let mut out = Vec::with_capacity((nw * nh) as usize * 4);
    for y in 0..nh {
        let (top, bottom) = (y * h, (y + 1) * h);
        for x in 0..nw {
            let (left, right) = (x * w, (x + 1) * w);
            let mut sum = [0.; 4];
            let area = (w * h) as f32;
            for sy in top / nh..bottom.div_ceil(nh) {
                let overlap_y = bottom.min((sy + 1) * nh) - top.max(sy * nh);
                for sx in left / nw..right.div_ceil(nw) {
                    let overlap_x = right.min((sx + 1) * nw) - left.max(sx * nw);
                    let weight = (overlap_x * overlap_y) as f32 / area;
                    let p = &src[((sy * w + sx) * 4) as usize..][..4];
                    let alpha = p[3] as f32 / 255.;
                    for c in 0..3 {
                        sum[c] += weight
                            * if srgb {
                                linear[p[c] as usize] * alpha
                            } else {
                                p[c] as f32 / 255.
                            };
                    }
                    sum[3] += weight * alpha;
                }
            }
            for channel in &sum[..3] {
                let v = if srgb {
                    let c = if sum[3] > 0. { channel / sum[3] } else { 0. };
                    if c <= 0.0031308 {
                        12.92 * c
                    } else {
                        1.055 * c.powf(1. / 2.4) - 0.055
                    }
                } else {
                    *channel
                };
                out.push((v * 255.).round() as u8);
            }
            out.push((sum[3] * 255.).round() as u8);
        }
    }
    out
}
pub fn upload(
    device: &Device,
    queue: &Queue,
    img: &Image,
    srgb: bool,
    mips: bool,
) -> (TextureView, u64) {
    let levels = if mips {
        img.width.max(img.height).ilog2() + 1
    } else {
        1
    };
    let mut size = Extent3d {
        width: img.width,
        height: img.height,
        depth_or_array_layers: 1,
    };
    let texture = device.create_texture(&TextureDescriptor {
        label: Some("Material texture"),
        size,
        mip_level_count: levels,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format: if srgb {
            TextureFormat::Rgba8UnormSrgb
        } else {
            TextureFormat::Rgba8Unorm
        },
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let mut src = Cow::Borrowed(img.rgba.as_slice());
    let mut total = 0;
    for level in 0..levels {
        queue.write_texture(
            TexelCopyTextureInfo {
                texture: &texture,
                mip_level: level,
                origin: Origin3d::ZERO,
                aspect: TextureAspect::All,
            },
            &src,
            TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(size.width * 4),
                rows_per_image: Some(size.height),
            },
            size,
        );
        total += src.len() as u64;
        if level + 1 < levels {
            let nw = (size.width / 2).max(1);
            let nh = (size.height / 2).max(1);
            src = Cow::Owned(reduced(&src, size.width, size.height, nw, nh, srgb));
            size.width = nw;
            size.height = nh;
        }
    }
    (texture.create_view(&Default::default()), total)
}
#[cfg(test)]
mod tests {
    use super::reduced;
    #[test]
    fn odd_size_energy_and_alpha() {
        let odd = [0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255];
        assert_eq!(reduced(&odd, 3, 1, 1, 1, false), [85, 85, 85, 255]);
        assert_eq!(reduced(&odd, 3, 1, 1, 1, true), [156, 156, 156, 255]);
        assert_eq!(
            reduced(&[255, 0, 0, 0, 0, 0, 255, 255], 2, 1, 1, 1, true),
            [0, 0, 255, 128]
        );
    }
}
