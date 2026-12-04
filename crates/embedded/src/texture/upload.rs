use super::{Channels, Image};
use wgpu::*;

/// Upload contiguous whole rows in order. Keep the preview bound while an
/// upload is pending. Drop this value to cancel without exposing partial data.
pub struct Upload {
    texture: Texture,
    image: Image,
    row: u32,
}

impl Upload {
    pub fn new(device: &Device, image: Image, label: Option<&str>) -> Result<Self, &'static str> {
        let max = device.limits().max_texture_dimension_2d;
        if image.reduced(1).is_none()
            || image.width > max
            || image.height > max
            || image.bytes().is_none()
        {
            return Err("Invalid texture dimensions");
        }
        let texture = device.create_texture(&TextureDescriptor {
            label,
            size: Extent3d {
                width: image.width,
                height: image.height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: match image.channels {
                Channels::Red => TextureFormat::R8Unorm,
                Channels::Rgba => TextureFormat::Rgba8Unorm,
            },
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
            view_formats: &[],
        });
        Ok(Self {
            texture,
            image,
            row: 0,
        })
    }

    /// Only the last write returns a usable view.
    pub fn append(
        &mut self,
        queue: &Queue,
        offset: usize,
        bytes: &[u8],
    ) -> Result<Option<TextureView>, &'static str> {
        let stride = self.image.stride().unwrap() as usize;
        if offset != self.row as usize * stride
            || bytes.is_empty()
            || !bytes.len().is_multiple_of(stride)
            || bytes.len() > self.image.bytes().unwrap() - offset
        {
            return Err("Expected contiguous complete texture rows");
        }
        let height = (bytes.len() / stride) as u32;
        queue.write_texture(
            TexelCopyTextureInfo {
                texture: &self.texture,
                mip_level: 0,
                origin: Origin3d {
                    x: 0,
                    y: self.row,
                    z: 0,
                },
                aspect: TextureAspect::All,
            },
            bytes,
            TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(stride as u32),
                rows_per_image: None,
            },
            Extent3d {
                width: self.image.width,
                height,
                depth_or_array_layers: 1,
            },
        );
        self.row += height;
        Ok((self.row == self.image.height).then(|| self.texture.create_view(&Default::default())))
    }
}
#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a graphics adapter"]
    fn exposes_only_complete_uploads() {
        let crate::gpu::GraphicsDevice { device, queue, .. } = pollster::block_on(
            crate::gpu::GraphicsDevice::open(&Instance::default(), None, PowerPreference::LowPower),
        )
        .unwrap();
        let mut upload = Upload::new(
            &device,
            Image {
                width: 4,
                height: 2,
                channels: Channels::Red,
            },
            None,
        )
        .unwrap();
        assert!(upload.append(&queue, 0, &[1; 3]).is_err());
        assert!(upload.append(&queue, 0, &[1; 4]).unwrap().is_none());
        assert!(upload.append(&queue, 0, &[1; 4]).is_err());
        assert!(upload.append(&queue, 4, &[1; 8]).is_err());
        assert!(upload.append(&queue, 4, &[2; 4]).unwrap().is_some());
        assert!(upload.append(&queue, 8, &[3; 4]).is_err());
        queue.submit([]);
    }
}
