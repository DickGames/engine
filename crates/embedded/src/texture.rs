//! Preview and progressive replacement for linear byte maps. Generate the
//! preview offline. Bind the replacement only once every row has arrived.
#[cfg(feature = "gpu")]
mod upload;
#[cfg(feature = "gpu")]
pub use upload::Upload;

#[derive(Clone, Copy)]
pub enum Channels {
    Red = 1,
    Rgba = 4,
}

#[derive(Clone, Copy)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub channels: Channels,
}

impl Image {
    pub fn reduced(self, factor: u32) -> Option<Self> {
        (factor != 0
            && self.width != 0
            && self.height != 0
            && self.width.is_multiple_of(factor)
            && self.height.is_multiple_of(factor))
        .then(|| Self {
            width: self.width / factor,
            height: self.height / factor,
            ..self
        })
    }
    fn stride(self) -> Option<u32> {
        self.width.checked_mul(self.channels as u32)
    }
    pub fn bytes(self) -> Option<usize> {
        (self.stride()? as usize).checked_mul(self.height as usize)
    }
    /// Box filter for linear data (not sRGB). Atlas tile boundaries must be
    /// multiples of factor so adjacent tiles never bleed into the preview.
    pub fn preview(self, pixels: &[u8], factor: u32) -> Option<Vec<u8>> {
        let small = self.reduced(factor)?;
        if pixels.len() != self.bytes()? {
            return None;
        }
        let n = factor as usize;
        let area = n.checked_mul(n)?;
        let channels = self.channels as usize;
        let stride = self.stride()? as usize;
        let mut out = Vec::with_capacity(small.bytes()?);
        for rows in pixels.chunks_exact(stride * n) {
            for x in (0..stride).step_by(n * channels) {
                let mut sums = [0u64; 4];
                for row in rows.chunks_exact(stride) {
                    for pixel in row[x..x + n * channels].chunks_exact(channels) {
                        for (sum, &value) in sums.iter_mut().zip(pixel) {
                            *sum += u64::from(value);
                        }
                    }
                }
                out.extend(
                    sums[..channels]
                        .iter()
                        .map(|&s| ((s + area as u64 / 2) / area as u64) as u8),
                );
            }
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn averages_linear_channels_inside_aligned_tiles_only() {
        let map = Image {
            width: 4,
            height: 2,
            channels: Channels::Red,
        };
        assert_eq!(
            map.preview(&[0, 1, 200, 200, 1, 0, 200, 200], 2),
            Some(vec![1, 200])
        );
        assert_eq!(map.preview(&[0; 8], 0), None);
        assert_eq!(map.preview(&[0; 8], 3), None);
        assert_eq!(map.preview(&[0; 7], 2), None);
        let rgba = Image {
            width: 2,
            height: 2,
            channels: Channels::Rgba,
        };
        assert_eq!(
            rgba.preview(&[2, 4, 6, 8].repeat(4), 2),
            Some(vec![2, 4, 6, 8])
        );
    }
}

/// Procedural flow, refraction, impact rings and caustics for custom water passes.
/// Prepend once to the host shader. No bindings, scene uniforms or textures required.
pub const WATER_FX_WGSL: &str = include_str!("water_fx.wgsl");

#[cfg(all(test, feature = "gpu"))]
#[test]
fn water_fx_validates() {
    use wgpu::naga::{front::wgsl, valid::*};
    let module = wgsl::parse_str(WATER_FX_WGSL).unwrap();
    Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .unwrap();
}
