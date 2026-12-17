//! Upload ordinary glTF images a mip at a time. Only the preceding reduction is retained.
use crate::asset::Image;
use crate::compressed_texture::{self, CompressedFormat, Error as Ktx2Error, Ktx2Texture};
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

/// Validate a selected KTX2 variant against the glTF image and sampling before upload.
fn prepare_ktx2_override<'a>(
    declared: CompressedFormat,
    bytes: &'a [u8],
    img: &Image,
    srgb: bool,
    limit: u32,
) -> Result<Ktx2Texture<'a>, String> {
    let parsed = Ktx2Texture::parse(bytes).map_err(|e| e.to_string())?;
    if parsed.format() != declared {
        return Err(format!(
            "KTX2 format {:?} does not match declared {declared:?}",
            parsed.format()
        ));
    }
    if parsed.format().is_srgb() != srgb {
        return Err(format!(
            "KTX2 format {:?} does not match glTF sampling (srgb={srgb})",
            parsed.format()
        ));
    }
    if parsed.width() != img.width || parsed.height() != img.height {
        return Err(format!(
            "KTX2 dimensions {}x{} do not match glTF image {}x{}",
            parsed.width(),
            parsed.height(),
            img.width,
            img.height
        ));
    }
    if parsed.width() > limit || parsed.height() > limit {
        return Err("Material texture exceeds GPU dimensions".into());
    }
    Ok(parsed)
}

/// Upload a glTF image, optionally replacing it with a verified GPU-ready KTX2 mip chain.
///
/// When `ktx2_variants` lists `(format, bytes)` pairs, the first entry whose
/// [`CompressedFormat`] is enabled on `device` is used. Malformed KTX2 payloads or
/// channel/format mismatches return an error. Missing compression support falls back to
/// [`upload`] using the ordinary RGBA image.
pub fn upload_material_image(
    device: &Device,
    queue: &Queue,
    img: &Image,
    srgb: bool,
    mips: bool,
    ktx2_variants: Option<&[(CompressedFormat, &[u8])]>,
) -> Result<(TextureView, u64), String> {
    let limit = device.limits().max_texture_dimension_2d;
    if img.width > limit || img.height > limit {
        return Err("Material texture exceeds GPU dimensions".into());
    }
    if let Some(variants) = ktx2_variants.filter(|v| !v.is_empty()) {
        if let Some((declared, bytes)) =
            compressed_texture::select_variant(device.features(), variants)
        {
            let parsed = prepare_ktx2_override(declared, bytes, img, srgb, limit)?;
            match parsed.upload(device, queue, Some("Material texture")) {
                Ok(uploaded) => return Ok((uploaded.view, uploaded.uploaded_bytes)),
                Err(Ktx2Error::UnsupportedFeature(_)) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
    }
    Ok(upload(device, queue, img, srgb, mips))
}
#[cfg(test)]
mod tests {
    use super::{prepare_ktx2_override, reduced};
    use crate::asset::Image;
    use crate::compressed_texture::CompressedFormat;

    const KTX2_MAGIC: [u8; 12] = [
        0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A,
    ];

    fn write_u32(buf: &mut [u8], offset: usize, value: u32) {
        buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }

    fn write_u64(buf: &mut [u8], offset: usize, value: u64) {
        buf[offset..offset + 8].copy_from_slice(&value.to_le_bytes());
    }

    fn minimal_ktx2(format: CompressedFormat, width: u32, height: u32) -> Vec<u8> {
        let layout = format.mip_layout(width, height, 0).expect("layout");
        let data_offset = 80 + 24;
        let align = format.block_bytes() as usize;
        let aligned = (data_offset + (align - 1)) & !(align - 1);
        let mut out = vec![0u8; aligned + layout.byte_size as usize];
        out[..12].copy_from_slice(&KTX2_MAGIC);
        write_u32(&mut out, 12, format.vk_format());
        write_u32(&mut out, 16, 1);
        write_u32(&mut out, 20, width);
        write_u32(&mut out, 24, height);
        write_u32(&mut out, 36, 1);
        write_u32(&mut out, 40, 1);
        write_u64(&mut out, 80, aligned as u64);
        write_u64(&mut out, 88, layout.byte_size);
        write_u64(&mut out, 96, layout.byte_size);
        out
    }

    fn image_8x8() -> Image {
        Image {
            rgba: vec![0u8; 8 * 8 * 4],
            width: 8,
            height: 8,
        }
    }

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

    #[test]
    fn prepare_rejects_malformed_magic() {
        let img = image_8x8();
        let err = prepare_ktx2_override(
            CompressedFormat::Bc7RgbaUnormSrgb,
            &[0u8; 32],
            &img,
            true,
            8192,
        )
        .expect_err("malformed");
        assert!(
            err.contains("magic")
                || err.contains("InvalidMagic")
                || err.contains("Truncated")
                || err.contains("KTX2")
                || err.contains("shorter"),
            "{err}"
        );
    }

    #[test]
    fn prepare_rejects_declared_format_mismatch() {
        let img = image_8x8();
        let ktx = minimal_ktx2(CompressedFormat::Bc7RgbaUnorm, 8, 8);
        let err = prepare_ktx2_override(
            CompressedFormat::Bc7RgbaUnormSrgb,
            &ktx,
            &img,
            true,
            8192,
        )
        .expect_err("declared mismatch");
        assert!(err.contains("does not match declared"), "{err}");
    }

    #[test]
    fn prepare_rejects_srgb_sampling_mismatch() {
        let img = image_8x8();
        let ktx = minimal_ktx2(CompressedFormat::Bc7RgbaUnorm, 8, 8);
        let err = prepare_ktx2_override(
            CompressedFormat::Bc7RgbaUnorm,
            &ktx,
            &img,
            true,
            8192,
        )
        .expect_err("srgb mismatch");
        assert!(err.contains("srgb"), "{err}");
    }

    #[test]
    fn prepare_rejects_dimension_mismatch() {
        let img = image_8x8();
        let ktx = minimal_ktx2(CompressedFormat::Bc7RgbaUnormSrgb, 16, 8);
        let err = prepare_ktx2_override(
            CompressedFormat::Bc7RgbaUnormSrgb,
            &ktx,
            &img,
            true,
            8192,
        )
        .expect_err("size mismatch");
        assert!(err.contains("8") && err.contains("16"), "{err}");
    }

    #[test]
    fn prepare_accepts_matching_srgb_override() {
        let img = image_8x8();
        let ktx = minimal_ktx2(CompressedFormat::Bc7RgbaUnormSrgb, 8, 8);
        prepare_ktx2_override(
            CompressedFormat::Bc7RgbaUnormSrgb,
            &ktx,
            &img,
            true,
            8192,
        )
        .expect("matching override");
    }
}
