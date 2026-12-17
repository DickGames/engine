//! Opt-in verified KTX2 compressed 2D GPU texture loader and wgpu uploader.
//!
//! Supports raw GPU-ready 2D mip chains without supercompression for BC7,
//! ETC2 RGBA8, and ASTC 4x4 (UNORM and sRGB).

use std::fmt;
use wgpu::{
    Adapter, AstcBlock, AstcChannel, Device, Extent3d, Features, Origin3d, Queue,
    TexelCopyBufferLayout, TexelCopyTextureInfo, Texture, TextureAspect, TextureDescriptor,
    TextureDimension, TextureFormat, TextureUsages, TextureView, TextureViewDescriptor,
};

const KTX2_MAGIC: [u8; 12] = [
    0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A,
];
const HEADER_SIZE: usize = 80;
const LEVEL_ENTRY_SIZE: usize = 24;

const VK_FORMAT_BC7_UNORM_BLOCK: u32 = 145;
const VK_FORMAT_BC7_SRGB_BLOCK: u32 = 146;
const VK_FORMAT_ETC2_R8G8B8A8_UNORM_BLOCK: u32 = 151;
const VK_FORMAT_ETC2_R8G8B8A8_SRGB_BLOCK: u32 = 152;
const VK_FORMAT_ASTC_4X4_UNORM_BLOCK: u32 = 157;
const VK_FORMAT_ASTC_4X4_SRGB_BLOCK: u32 = 158;

/// Supported GPU-ready block-compressed texture formats.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CompressedFormat {
    Bc7RgbaUnorm,
    Bc7RgbaUnormSrgb,
    Etc2Rgba8Unorm,
    Etc2Rgba8UnormSrgb,
    Astc4x4Unorm,
    Astc4x4UnormSrgb,
}

impl CompressedFormat {
    /// Map a Vulkan `VkFormat` enum value to a supported compressed format.
    pub const fn from_vk_format(vk_format: u32) -> Option<Self> {
        match vk_format {
            VK_FORMAT_BC7_UNORM_BLOCK => Some(Self::Bc7RgbaUnorm),
            VK_FORMAT_BC7_SRGB_BLOCK => Some(Self::Bc7RgbaUnormSrgb),
            VK_FORMAT_ETC2_R8G8B8A8_UNORM_BLOCK => Some(Self::Etc2Rgba8Unorm),
            VK_FORMAT_ETC2_R8G8B8A8_SRGB_BLOCK => Some(Self::Etc2Rgba8UnormSrgb),
            VK_FORMAT_ASTC_4X4_UNORM_BLOCK => Some(Self::Astc4x4Unorm),
            VK_FORMAT_ASTC_4X4_SRGB_BLOCK => Some(Self::Astc4x4UnormSrgb),
            _ => None,
        }
    }

    /// Corresponding Vulkan `VkFormat` enum value.
    pub const fn vk_format(self) -> u32 {
        match self {
            Self::Bc7RgbaUnorm => VK_FORMAT_BC7_UNORM_BLOCK,
            Self::Bc7RgbaUnormSrgb => VK_FORMAT_BC7_SRGB_BLOCK,
            Self::Etc2Rgba8Unorm => VK_FORMAT_ETC2_R8G8B8A8_UNORM_BLOCK,
            Self::Etc2Rgba8UnormSrgb => VK_FORMAT_ETC2_R8G8B8A8_SRGB_BLOCK,
            Self::Astc4x4Unorm => VK_FORMAT_ASTC_4X4_UNORM_BLOCK,
            Self::Astc4x4UnormSrgb => VK_FORMAT_ASTC_4X4_SRGB_BLOCK,
        }
    }

    /// Matching `wgpu::TextureFormat`.
    pub const fn wgpu_format(self) -> TextureFormat {
        match self {
            Self::Bc7RgbaUnorm => TextureFormat::Bc7RgbaUnorm,
            Self::Bc7RgbaUnormSrgb => TextureFormat::Bc7RgbaUnormSrgb,
            Self::Etc2Rgba8Unorm => TextureFormat::Etc2Rgba8Unorm,
            Self::Etc2Rgba8UnormSrgb => TextureFormat::Etc2Rgba8UnormSrgb,
            Self::Astc4x4Unorm => TextureFormat::Astc {
                block: AstcBlock::B4x4,
                channel: AstcChannel::Unorm,
            },
            Self::Astc4x4UnormSrgb => TextureFormat::Astc {
                block: AstcBlock::B4x4,
                channel: AstcChannel::UnormSrgb,
            },
        }
    }

    /// `wgpu::Features` flag required on the adapter/device to create and sample this format.
    pub const fn required_feature(self) -> Features {
        match self {
            Self::Bc7RgbaUnorm | Self::Bc7RgbaUnormSrgb => Features::TEXTURE_COMPRESSION_BC,
            Self::Etc2Rgba8Unorm | Self::Etc2Rgba8UnormSrgb => Features::TEXTURE_COMPRESSION_ETC2,
            Self::Astc4x4Unorm | Self::Astc4x4UnormSrgb => Features::TEXTURE_COMPRESSION_ASTC,
        }
    }

    /// Block dimensions in texels `(width, height)`.
    pub const fn block_dimensions(self) -> (u32, u32) {
        (4, 4)
    }

    /// Encoded size of one compressed block in bytes.
    pub const fn block_bytes(self) -> u32 {
        16
    }

    /// Whether this format decodes sRGB color values on sample.
    pub const fn is_srgb(self) -> bool {
        matches!(
            self,
            Self::Bc7RgbaUnormSrgb | Self::Etc2Rgba8UnormSrgb | Self::Astc4x4UnormSrgb
        )
    }

    /// Compute the verified block layout for mip `level` of a `width x height` 2D texture.
    pub fn mip_layout(self, width: u32, height: u32, level: u32) -> Option<MipLayout> {
        if width == 0 || height == 0 || level >= max_mip_levels(width, height) {
            return None;
        }
        let (bw, bh) = self.block_dimensions();
        let mip_width = width.checked_shr(level).unwrap_or(0).max(1);
        let mip_height = height.checked_shr(level).unwrap_or(0).max(1);
        let blocks_x = mip_width.div_ceil(bw);
        let blocks_y = mip_height.div_ceil(bh);
        let copy_width = blocks_x.checked_mul(bw)?;
        let copy_height = blocks_y.checked_mul(bh)?;
        let bytes_per_row = blocks_x.checked_mul(self.block_bytes())?;
        let byte_size = u64::from(bytes_per_row).checked_mul(u64::from(blocks_y))?;
        Some(MipLayout {
            width: mip_width,
            height: mip_height,
            copy_width,
            copy_height,
            blocks_x,
            blocks_y,
            bytes_per_row,
            byte_size,
        })
    }
}

/// Mask of compressed texture features supported by `adapter`.
pub fn supported_features(adapter: &Adapter) -> Features {
    adapter.features()
        & (Features::TEXTURE_COMPRESSION_BC
            | Features::TEXTURE_COMPRESSION_ETC2
            | Features::TEXTURE_COMPRESSION_ASTC)
}

/// Return whether `features` enable `format`.
pub fn supports_format(features: Features, format: CompressedFormat) -> bool {
    features.contains(format.required_feature())
}

/// Pick the highest-priority supported format, or `None` to fall back to ordinary GLB textures.
pub fn select_format(features: Features, candidates: &[CompressedFormat]) -> Option<CompressedFormat> {
    candidates
        .iter()
        .copied()
        .find(|&format| supports_format(features, format))
}

/// Adapter convenience wrapper around [`select_format`].
pub fn select_for_adapter(
    adapter: &Adapter,
    candidates: &[CompressedFormat],
) -> Option<CompressedFormat> {
    select_format(adapter.features(), candidates)
}

/// Pick the highest-priority supported variant, or `None` to fall back to ordinary GLB textures.
pub fn select_variant<'a, T>(
    features: Features,
    variants: &'a [(CompressedFormat, T)],
) -> Option<(CompressedFormat, &'a T)> {
    variants
        .iter()
        .find(|(format, _)| supports_format(features, *format))
        .map(|(format, value)| (*format, value))
}

/// Adapter convenience wrapper around [`select_variant`].
pub fn select_variant_for_adapter<'a, T>(
    adapter: &Adapter,
    variants: &'a [(CompressedFormat, T)],
) -> Option<(CompressedFormat, &'a T)> {
    select_variant(adapter.features(), variants)
}

/// Per-mip block geometry and byte sizing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MipLayout {
    pub width: u32,
    pub height: u32,
    pub copy_width: u32,
    pub copy_height: u32,
    pub blocks_x: u32,
    pub blocks_y: u32,
    pub bytes_per_row: u32,
    pub byte_size: u64,
}

/// Borrowed verified payload for a single mip level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MipLevel<'a> {
    pub level: u32,
    pub layout: MipLayout,
    pub data: &'a [u8],
}

/// Per-level validation failure details.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LevelError {
    CompressedLengthMismatch {
        byte_length: u64,
        uncompressed_byte_length: u64,
    },
    UnexpectedByteLength {
        actual: u64,
        expected: u64,
    },
    UnalignedOffset {
        offset: u64,
        alignment: u64,
    },
    OverlapsHeaderOrIndex {
        offset: u64,
        min_offset: u64,
    },
    OutOfBounds {
        offset: u64,
        length: u64,
        file_length: usize,
    },
}

/// Validation or upload failure for a compressed KTX2 texture.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    TruncatedHeader,
    InvalidMagic,
    UnsupportedFormat(u32),
    InvalidTypeSize(u32),
    InvalidDimensions {
        width: u32,
        height: u32,
        depth: u32,
    },
    UnalignedDimensions {
        width: u32,
        height: u32,
        block_width: u32,
        block_height: u32,
    },
    UnsupportedArrayOrCube {
        layers: u32,
        faces: u32,
    },
    InvalidLevelCount {
        count: u32,
        max: u32,
    },
    UnsupportedSupercompression(u32),
    InvalidIndexSection {
        section: &'static str,
    },
    TruncatedLevelIndex,
    InvalidLevel {
        level: u32,
        reason: LevelError,
    },
    OverlappingSections,
    UnsupportedFeature(Features),
    ExceedsDeviceLimits {
        width: u32,
        height: u32,
        max_dimension: u32,
    },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedHeader => f.write_str("KTX2 input is shorter than the 80-byte header"),
            Self::InvalidMagic => f.write_str("KTX2 identifier magic bytes do not match"),
            Self::UnsupportedFormat(vk) => {
                write!(f, "unsupported KTX2 VkFormat {vk}")
            }
            Self::InvalidTypeSize(size) => {
                write!(f, "compressed KTX2 typeSize must be 1, got {size}")
            }
            Self::InvalidDimensions {
                width,
                height,
                depth,
            } => write!(
                f,
                "invalid 2D KTX2 dimensions {width}x{height}x{depth} (require width>0, height>0, depth=0)"
            ),
            Self::UnalignedDimensions {
                width,
                height,
                block_width,
                block_height,
            } => write!(
                f,
                "KTX2 dimensions {width}x{height} are not multiples of {block_width}x{block_height} blocks"
            ),
            Self::UnsupportedArrayOrCube { layers, faces } => write!(
                f,
                "only non-array 2D KTX2 textures are supported (layers={layers}, faces={faces})"
            ),
            Self::InvalidLevelCount { count, max } => write!(
                f,
                "invalid KTX2 mip levelCount {count} (expected 1..={max})"
            ),
            Self::UnsupportedSupercompression(scheme) => write!(
                f,
                "KTX2 supercompression scheme {scheme} is not supported (expected 0)"
            ),
            Self::InvalidIndexSection { section } => {
                write!(f, "invalid KTX2 {section} header index range or alignment")
            }
            Self::TruncatedLevelIndex => {
                f.write_str("KTX2 input is truncated before the end of the level index")
            }
            Self::InvalidLevel { level, reason } => match reason {
                LevelError::CompressedLengthMismatch {
                    byte_length,
                    uncompressed_byte_length,
                } => write!(
                    f,
                    "KTX2 mip {level} byteLength ({byte_length}) != uncompressedByteLength ({uncompressed_byte_length})"
                ),
                LevelError::UnexpectedByteLength { actual, expected } => write!(
                    f,
                    "KTX2 mip {level} byteLength ({actual}) does not match expected block size ({expected})"
                ),
                LevelError::UnalignedOffset { offset, alignment } => write!(
                    f,
                    "KTX2 mip {level} byteOffset ({offset}) is not aligned to {alignment} bytes"
                ),
                LevelError::OverlapsHeaderOrIndex { offset, min_offset } => write!(
                    f,
                    "KTX2 mip {level} byteOffset ({offset}) overlaps header or level index (min {min_offset})"
                ),
                LevelError::OutOfBounds {
                    offset,
                    length,
                    file_length,
                } => write!(
                    f,
                    "KTX2 mip {level} range {offset}..+{length} exceeds input length {file_length}"
                ),
            },
            Self::OverlappingSections => {
                f.write_str("KTX2 metadata or mip level byte ranges overlap")
            }
            Self::UnsupportedFeature(feature) => {
                write!(f, "wgpu device does not enable required feature {feature:?}")
            }
            Self::ExceedsDeviceLimits {
                width,
                height,
                max_dimension,
            } => write!(
                f,
                "KTX2 dimensions {width}x{height} exceed device max_texture_dimension_2d ({max_dimension})"
            ),
        }
    }
}

impl std::error::Error for Error {}

/// Verified zero-copy view of a raw GPU-ready 2D KTX2 mip chain.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ktx2Texture<'a> {
    format: CompressedFormat,
    width: u32,
    height: u32,
    levels: Vec<MipLevel<'a>>,
    total_bytes: u64,
}

/// GPU texture and default view produced by uploading a [`Ktx2Texture`].
pub struct UploadedCompressedTexture {
    pub texture: Texture,
    pub view: TextureView,
    pub format: CompressedFormat,
    pub width: u32,
    pub height: u32,
    pub mip_level_count: u32,
    pub uploaded_bytes: u64,
}

impl<'a> Ktx2Texture<'a> {
    /// Parse and strictly verify a raw GPU-ready 2D KTX2 mip chain without panicking.
    pub fn parse(bytes: &'a [u8]) -> Result<Self, Error> {
        if bytes.len() < HEADER_SIZE {
            return Err(Error::TruncatedHeader);
        }
        if bytes.get(..KTX2_MAGIC.len()) != Some(KTX2_MAGIC.as_slice()) {
            return Err(Error::InvalidMagic);
        }

        let vk_format = read_u32(bytes, 12).ok_or(Error::TruncatedHeader)?;
        let type_size = read_u32(bytes, 16).ok_or(Error::TruncatedHeader)?;
        let width = read_u32(bytes, 20).ok_or(Error::TruncatedHeader)?;
        let height = read_u32(bytes, 24).ok_or(Error::TruncatedHeader)?;
        let depth = read_u32(bytes, 28).ok_or(Error::TruncatedHeader)?;
        let layers = read_u32(bytes, 32).ok_or(Error::TruncatedHeader)?;
        let faces = read_u32(bytes, 36).ok_or(Error::TruncatedHeader)?;
        let level_count = read_u32(bytes, 40).ok_or(Error::TruncatedHeader)?;
        let supercompression = read_u32(bytes, 44).ok_or(Error::TruncatedHeader)?;
        let dfd_offset = read_u32(bytes, 48).ok_or(Error::TruncatedHeader)?;
        let dfd_length = read_u32(bytes, 52).ok_or(Error::TruncatedHeader)?;
        let kvd_offset = read_u32(bytes, 56).ok_or(Error::TruncatedHeader)?;
        let kvd_length = read_u32(bytes, 60).ok_or(Error::TruncatedHeader)?;
        let sgd_offset = read_u64(bytes, 64).ok_or(Error::TruncatedHeader)?;
        let sgd_length = read_u64(bytes, 72).ok_or(Error::TruncatedHeader)?;

        let format =
            CompressedFormat::from_vk_format(vk_format).ok_or(Error::UnsupportedFormat(vk_format))?;
        if type_size != 1 {
            return Err(Error::InvalidTypeSize(type_size));
        }
        if width == 0 || height == 0 || depth != 0 {
            return Err(Error::InvalidDimensions {
                width,
                height,
                depth,
            });
        }
        let (block_width, block_height) = format.block_dimensions();
        if width % block_width != 0 || height % block_height != 0 {
            return Err(Error::UnalignedDimensions {
                width,
                height,
                block_width,
                block_height,
            });
        }
        if layers != 0 || faces != 1 {
            return Err(Error::UnsupportedArrayOrCube { layers, faces });
        }

        let max_levels = max_mip_levels(width, height);
        if level_count == 0 || level_count > max_levels {
            return Err(Error::InvalidLevelCount {
                count: level_count,
                max: max_levels,
            });
        }
        if supercompression != 0 {
            return Err(Error::UnsupportedSupercompression(supercompression));
        }
        if sgd_offset != 0 || sgd_length != 0 {
            return Err(Error::InvalidIndexSection { section: "sgd" });
        }

        let level_index_bytes = (level_count as usize)
            .checked_mul(LEVEL_ENTRY_SIZE)
            .ok_or(Error::TruncatedLevelIndex)?;
        let level_index_end = HEADER_SIZE
            .checked_add(level_index_bytes)
            .ok_or(Error::TruncatedLevelIndex)?;
        if level_index_end > bytes.len() {
            return Err(Error::TruncatedLevelIndex);
        }

        let file_len_u64 = bytes.len() as u64;
        let min_data_offset = level_index_end as u64;
        let mut regions = Vec::with_capacity(level_count as usize + 3);
        regions.push((0u64, min_data_offset));

        validate_optional_section(
            "dfd",
            u64::from(dfd_offset),
            u64::from(dfd_length),
            min_data_offset,
            file_len_u64,
            &mut regions,
        )?;
        validate_optional_section(
            "kvd",
            u64::from(kvd_offset),
            u64::from(kvd_length),
            min_data_offset,
            file_len_u64,
            &mut regions,
        )?;

        let alignment = u64::from(format.block_bytes());
        let mut levels = Vec::with_capacity(level_count as usize);
        let mut total_bytes = 0u64;

        for level in 0..level_count {
            let entry_offset = HEADER_SIZE + (level as usize) * LEVEL_ENTRY_SIZE;
            let byte_offset = read_u64(bytes, entry_offset).ok_or(Error::TruncatedLevelIndex)?;
            let byte_length =
                read_u64(bytes, entry_offset + 8).ok_or(Error::TruncatedLevelIndex)?;
            let uncompressed_byte_length =
                read_u64(bytes, entry_offset + 16).ok_or(Error::TruncatedLevelIndex)?;

            if byte_length != uncompressed_byte_length {
                return Err(Error::InvalidLevel {
                    level,
                    reason: LevelError::CompressedLengthMismatch {
                        byte_length,
                        uncompressed_byte_length,
                    },
                });
            }

            let layout = format
                .mip_layout(width, height, level)
                .ok_or(Error::InvalidDimensions {
                    width,
                    height,
                    depth,
                })?;

            if byte_length != layout.byte_size {
                return Err(Error::InvalidLevel {
                    level,
                    reason: LevelError::UnexpectedByteLength {
                        actual: byte_length,
                        expected: layout.byte_size,
                    },
                });
            }
            if byte_offset % alignment != 0 {
                return Err(Error::InvalidLevel {
                    level,
                    reason: LevelError::UnalignedOffset {
                        offset: byte_offset,
                        alignment,
                    },
                });
            }
            if byte_offset < min_data_offset {
                return Err(Error::InvalidLevel {
                    level,
                    reason: LevelError::OverlapsHeaderOrIndex {
                        offset: byte_offset,
                        min_offset: min_data_offset,
                    },
                });
            }

            let end_u64 = byte_offset
                .checked_add(byte_length)
                .ok_or(Error::InvalidLevel {
                    level,
                    reason: LevelError::OutOfBounds {
                        offset: byte_offset,
                        length: byte_length,
                        file_length: bytes.len(),
                    },
                })?;
            if end_u64 > file_len_u64 {
                return Err(Error::InvalidLevel {
                    level,
                    reason: LevelError::OutOfBounds {
                        offset: byte_offset,
                        length: byte_length,
                        file_length: bytes.len(),
                    },
                });
            }

            let start = usize::try_from(byte_offset).map_err(|_| Error::InvalidLevel {
                level,
                reason: LevelError::OutOfBounds {
                    offset: byte_offset,
                    length: byte_length,
                    file_length: bytes.len(),
                },
            })?;
            let end = usize::try_from(end_u64).map_err(|_| Error::InvalidLevel {
                level,
                reason: LevelError::OutOfBounds {
                    offset: byte_offset,
                    length: byte_length,
                    file_length: bytes.len(),
                },
            })?;
            let data = bytes.get(start..end).ok_or(Error::InvalidLevel {
                level,
                reason: LevelError::OutOfBounds {
                    offset: byte_offset,
                    length: byte_length,
                    file_length: bytes.len(),
                },
            })?;

            regions.push((byte_offset, end_u64));
            total_bytes = total_bytes
                .checked_add(byte_length)
                .ok_or(Error::InvalidLevel {
                    level,
                    reason: LevelError::OutOfBounds {
                        offset: byte_offset,
                        length: byte_length,
                        file_length: bytes.len(),
                    },
                })?;
            levels.push(MipLevel {
                level,
                layout,
                data,
            });
        }

        regions.sort_unstable();
        for pair in regions.windows(2) {
            if pair[0].1 > pair[1].0 {
                return Err(Error::OverlappingSections);
            }
        }

        Ok(Self {
            format,
            width,
            height,
            levels,
            total_bytes,
        })
    }

    pub const fn format(&self) -> CompressedFormat {
        self.format
    }

    pub const fn width(&self) -> u32 {
        self.width
    }

    pub const fn height(&self) -> u32 {
        self.height
    }

    pub fn level_count(&self) -> u32 {
        self.levels.len() as u32
    }

    pub fn levels(&self) -> &[MipLevel<'a>] {
        &self.levels
    }

    pub const fn total_bytes(&self) -> u64 {
        self.total_bytes
    }

    /// Create the GPU texture and upload every mip level through `queue.write_texture`.
    pub fn upload(
        &self,
        device: &Device,
        queue: &Queue,
        label: Option<&str>,
    ) -> Result<UploadedCompressedTexture, Error> {
        let required = self.format.required_feature();
        if !device.features().contains(required) {
            return Err(Error::UnsupportedFeature(required));
        }

        let max_dimension = device.limits().max_texture_dimension_2d;
        if self.width > max_dimension || self.height > max_dimension {
            return Err(Error::ExceedsDeviceLimits {
                width: self.width,
                height: self.height,
                max_dimension,
            });
        }

        let mip_level_count = self.level_count();
        let texture = device.create_texture(&TextureDescriptor {
            label,
            size: Extent3d {
                width: self.width,
                height: self.height,
                depth_or_array_layers: 1,
            },
            mip_level_count,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: self.format.wgpu_format(),
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
            view_formats: &[],
        });

        for mip in &self.levels {
            queue.write_texture(
                TexelCopyTextureInfo {
                    texture: &texture,
                    mip_level: mip.level,
                    origin: Origin3d::ZERO,
                    aspect: TextureAspect::All,
                },
                mip.data,
                TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(mip.layout.bytes_per_row),
                    rows_per_image: Some(mip.layout.blocks_y),
                },
                Extent3d {
                    width: mip.layout.copy_width,
                    height: mip.layout.copy_height,
                    depth_or_array_layers: 1,
                },
            );
        }

        let view = texture.create_view(&TextureViewDescriptor::default());
        Ok(UploadedCompressedTexture {
            texture,
            view,
            format: self.format,
            width: self.width,
            height: self.height,
            mip_level_count,
            uploaded_bytes: self.total_bytes,
        })
    }
}

/// Parse, verify, and upload a raw KTX2 2D mip chain in one call.
pub fn upload_ktx2(
    device: &Device,
    queue: &Queue,
    bytes: &[u8],
    label: Option<&str>,
) -> Result<UploadedCompressedTexture, Error> {
    Ktx2Texture::parse(bytes)?.upload(device, queue, label)
}

const fn max_mip_levels(width: u32, height: u32) -> u32 {
    let max_side = if width >= height { width } else { height };
    max_side.ilog2() + 1
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(4)?)?;
    let array: [u8; 4] = slice.try_into().ok()?;
    Some(u32::from_le_bytes(array))
}

fn read_u64(bytes: &[u8], offset: usize) -> Option<u64> {
    let slice = bytes.get(offset..offset.checked_add(8)?)?;
    let array: [u8; 8] = slice.try_into().ok()?;
    Some(u64::from_le_bytes(array))
}

fn validate_optional_section(
    section: &'static str,
    offset: u64,
    length: u64,
    min_offset: u64,
    file_len: u64,
    regions: &mut Vec<(u64, u64)>,
) -> Result<(), Error> {
    if length == 0 {
        if offset != 0 {
            return Err(Error::InvalidIndexSection { section });
        }
        return Ok(());
    }
    if offset < min_offset || offset % 4 != 0 {
        return Err(Error::InvalidIndexSection { section });
    }
    let end = offset
        .checked_add(length)
        .ok_or(Error::InvalidIndexSection { section })?;
    if end > file_len {
        return Err(Error::InvalidIndexSection { section });
    }
    regions.push((offset, end));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use wgpu::{DeviceDescriptor, ErrorFilter, Instance, Limits, PowerPreference, RequestAdapterOptions};

    fn write_u32(buf: &mut [u8], offset: usize, value: u32) {
        buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }

    fn write_u64(buf: &mut [u8], offset: usize, value: u64) {
        buf[offset..offset + 8].copy_from_slice(&value.to_le_bytes());
    }

    fn align_up(value: usize, align: usize) -> usize {
        let rem = value % align;
        if rem == 0 {
            value
        } else {
            value + (align - rem)
        }
    }

    fn build_ktx2(
        format: CompressedFormat,
        width: u32,
        height: u32,
        level_count: u32,
        dfd: &[u8],
        kvd: &[u8],
        smallest_first: bool,
    ) -> Vec<u8> {
        let level_index_end = HEADER_SIZE + (level_count as usize) * LEVEL_ENTRY_SIZE;
        let mut cursor = level_index_end;

        let (dfd_offset, dfd_length) = if dfd.is_empty() {
            (0usize, 0usize)
        } else {
            cursor = align_up(cursor, 4);
            let off = cursor;
            cursor += dfd.len();
            (off, dfd.len())
        };

        let (kvd_offset, kvd_length) = if kvd.is_empty() {
            (0usize, 0usize)
        } else {
            cursor = align_up(cursor, 4);
            let off = cursor;
            cursor += kvd.len();
            (off, kvd.len())
        };

        let alignment = format.block_bytes() as usize;
        let mut mip_entries = vec![(0u64, 0u64); level_count as usize];
        let order: Vec<u32> = if smallest_first {
            (0..level_count).rev().collect()
        } else {
            (0..level_count).collect()
        };

        for level in order {
            let layout = format
                .mip_layout(width, height, level)
                .expect("valid synthetic mip layout");
            cursor = align_up(cursor, alignment);
            let len = layout.byte_size as usize;
            mip_entries[level as usize] = (cursor as u64, layout.byte_size);
            cursor += len;
        }

        let mut out = vec![0u8; cursor];
        out[..12].copy_from_slice(&KTX2_MAGIC);
        write_u32(&mut out, 12, format.vk_format());
        write_u32(&mut out, 16, 1);
        write_u32(&mut out, 20, width);
        write_u32(&mut out, 24, height);
        write_u32(&mut out, 28, 0);
        write_u32(&mut out, 32, 0);
        write_u32(&mut out, 36, 1);
        write_u32(&mut out, 40, level_count);
        write_u32(&mut out, 44, 0);
        write_u32(&mut out, 48, dfd_offset as u32);
        write_u32(&mut out, 52, dfd_length as u32);
        write_u32(&mut out, 56, kvd_offset as u32);
        write_u32(&mut out, 60, kvd_length as u32);
        write_u64(&mut out, 64, 0);
        write_u64(&mut out, 72, 0);

        if !dfd.is_empty() {
            out[dfd_offset..dfd_offset + dfd_length].copy_from_slice(dfd);
        }
        if !kvd.is_empty() {
            out[kvd_offset..kvd_offset + kvd_length].copy_from_slice(kvd);
        }

        for (level, &(offset, length)) in mip_entries.iter().enumerate() {
            let entry = HEADER_SIZE + level * LEVEL_ENTRY_SIZE;
            write_u64(&mut out, entry, offset);
            write_u64(&mut out, entry + 8, length);
            write_u64(&mut out, entry + 16, length);

            let start = offset as usize;
            let end = start + length as usize;
            let fill = ((level as u8).wrapping_mul(37)).wrapping_add(11);
            out[start..end].fill(fill);
        }

        out
    }

    #[test]
    fn parse_all_supported_formats_and_non_square_mip_chain() {
        let all = [
            (
                CompressedFormat::Bc7RgbaUnorm,
                TextureFormat::Bc7RgbaUnorm,
                Features::TEXTURE_COMPRESSION_BC,
                false,
            ),
            (
                CompressedFormat::Bc7RgbaUnormSrgb,
                TextureFormat::Bc7RgbaUnormSrgb,
                Features::TEXTURE_COMPRESSION_BC,
                true,
            ),
            (
                CompressedFormat::Etc2Rgba8Unorm,
                TextureFormat::Etc2Rgba8Unorm,
                Features::TEXTURE_COMPRESSION_ETC2,
                false,
            ),
            (
                CompressedFormat::Etc2Rgba8UnormSrgb,
                TextureFormat::Etc2Rgba8UnormSrgb,
                Features::TEXTURE_COMPRESSION_ETC2,
                true,
            ),
            (
                CompressedFormat::Astc4x4Unorm,
                TextureFormat::Astc {
                    block: AstcBlock::B4x4,
                    channel: AstcChannel::Unorm,
                },
                Features::TEXTURE_COMPRESSION_ASTC,
                false,
            ),
            (
                CompressedFormat::Astc4x4UnormSrgb,
                TextureFormat::Astc {
                    block: AstcBlock::B4x4,
                    channel: AstcChannel::UnormSrgb,
                },
                Features::TEXTURE_COMPRESSION_ASTC,
                true,
            ),
        ];

        for (format, wgpu_fmt, feature, srgb) in all {
            assert_eq!(format.wgpu_format(), wgpu_fmt);
            assert_eq!(format.required_feature(), feature);
            assert_eq!(format.is_srgb(), srgb);
            assert_eq!(CompressedFormat::from_vk_format(format.vk_format()), Some(format));

            let bytes = build_ktx2(format, 16, 8, 5, &[1, 2, 3, 4], &[9, 8, 7, 6], true);
            let parsed = Ktx2Texture::parse(&bytes).expect("valid KTX2 must parse");
            assert_eq!(parsed.format(), format);
            assert_eq!(parsed.width(), 16);
            assert_eq!(parsed.height(), 8);
            assert_eq!(parsed.level_count(), 5);
            // 16x8 (8 blocks=128B), 8x4 (2 blocks=32B), 4x2 (1=16B), 2x1 (1=16B), 1x1 (1=16B)
            assert_eq!(parsed.total_bytes(), 128 + 32 + 16 + 16 + 16);

            let expected = [
                (16, 8, 16, 8, 4, 2, 64, 128),
                (8, 4, 8, 4, 2, 1, 32, 32),
                (4, 2, 4, 4, 1, 1, 16, 16),
                (2, 1, 4, 4, 1, 1, 16, 16),
                (1, 1, 4, 4, 1, 1, 16, 16),
            ];
            for (i, &(w, h, cw, ch, bx, by, bpr, size)) in expected.iter().enumerate() {
                let mip = parsed.levels()[i];
                assert_eq!(mip.level, i as u32);
                assert_eq!(mip.layout.width, w);
                assert_eq!(mip.layout.height, h);
                assert_eq!(mip.layout.copy_width, cw);
                assert_eq!(mip.layout.copy_height, ch);
                assert_eq!(mip.layout.blocks_x, bx);
                assert_eq!(mip.layout.blocks_y, by);
                assert_eq!(mip.layout.bytes_per_row, bpr);
                assert_eq!(mip.layout.byte_size, size);
                let fill = ((i as u8).wrapping_mul(37)).wrapping_add(11);
                assert!(mip.data.iter().all(|&b| b == fill));
            }
        }
    }

    #[test]
    fn parse_accepts_largest_first_level_layout() {
        let bytes = build_ktx2(CompressedFormat::Bc7RgbaUnorm, 8, 8, 4, &[], &[], false);
        let parsed = Ktx2Texture::parse(&bytes).expect("largest-first layout is valid");
        assert_eq!(parsed.level_count(), 4);
        assert_eq!(parsed.total_bytes(), 64 + 16 + 16 + 16);
    }

    #[test]
    fn rejects_malformed_headers_and_metadata() {
        assert_eq!(Ktx2Texture::parse(&[]), Err(Error::TruncatedHeader));
        assert_eq!(Ktx2Texture::parse(&[0u8; 79]), Err(Error::TruncatedHeader));

        let base = build_ktx2(CompressedFormat::Bc7RgbaUnormSrgb, 8, 8, 4, &[], &[], true);

        let mut bad = base.clone();
        bad[0] ^= 0xFF;
        assert_eq!(Ktx2Texture::parse(&bad), Err(Error::InvalidMagic));

        let mut bad = base.clone();
        write_u32(&mut bad, 12, 37); // VK_FORMAT_R8G8B8A8_UNORM
        assert_eq!(Ktx2Texture::parse(&bad), Err(Error::UnsupportedFormat(37)));

        let mut bad = base.clone();
        write_u32(&mut bad, 16, 4);
        assert_eq!(Ktx2Texture::parse(&bad), Err(Error::InvalidTypeSize(4)));

        let mut bad = base.clone();
        write_u32(&mut bad, 20, 0);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidDimensions {
                width: 0,
                height: 8,
                depth: 0
            })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 28, 1);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidDimensions {
                width: 8,
                height: 8,
                depth: 1
            })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 20, 6);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::UnalignedDimensions {
                width: 6,
                height: 8,
                block_width: 4,
                block_height: 4
            })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 32, 2);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::UnsupportedArrayOrCube {
                layers: 2,
                faces: 1
            })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 36, 6);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::UnsupportedArrayOrCube {
                layers: 0,
                faces: 6
            })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 40, 0);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevelCount { count: 0, max: 4 })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 40, 5);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevelCount { count: 5, max: 4 })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 44, 2); // Zstd
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::UnsupportedSupercompression(2))
        );

        let mut bad = base.clone();
        write_u64(&mut bad, 72, 16);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidIndexSection { section: "sgd" })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 48, 176); // non-zero dfd offset with zero length
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidIndexSection { section: "dfd" })
        );

        let mut bad = base.clone();
        write_u32(&mut bad, 56, 177); // unaligned kvd offset
        write_u32(&mut bad, 60, 4);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidIndexSection { section: "kvd" })
        );

        let truncated_index = &base[..HEADER_SIZE + LEVEL_ENTRY_SIZE];
        assert_eq!(
            Ktx2Texture::parse(truncated_index),
            Err(Error::TruncatedLevelIndex)
        );
    }

    #[test]
    fn rejects_malformed_level_bounds_alignment_and_overlap() {
        let base = build_ktx2(CompressedFormat::Etc2Rgba8Unorm, 8, 8, 2, &[], &[], true);

        // Compressed length mismatch
        let mut bad = base.clone();
        write_u64(&mut bad, HEADER_SIZE + 8, 63);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevel {
                level: 0,
                reason: LevelError::CompressedLengthMismatch {
                    byte_length: 63,
                    uncompressed_byte_length: 64
                }
            })
        );

        // Wrong expected byte size
        let mut bad = base.clone();
        write_u64(&mut bad, HEADER_SIZE + 8, 48);
        write_u64(&mut bad, HEADER_SIZE + 16, 48);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevel {
                level: 0,
                reason: LevelError::UnexpectedByteLength {
                    actual: 48,
                    expected: 64
                }
            })
        );

        // Unaligned level byte offset
        let mut bad = base.clone();
        let orig_offset = read_u64(&bad, HEADER_SIZE).unwrap();
        write_u64(&mut bad, HEADER_SIZE, orig_offset + 4);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevel {
                level: 0,
                reason: LevelError::UnalignedOffset {
                    offset: orig_offset + 4,
                    alignment: 16
                }
            })
        );

        // Offset inside header/index
        let mut bad = base.clone();
        write_u64(&mut bad, HEADER_SIZE, 64);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevel {
                level: 0,
                reason: LevelError::OverlapsHeaderOrIndex {
                    offset: 64,
                    min_offset: (HEADER_SIZE + 2 * LEVEL_ENTRY_SIZE) as u64
                }
            })
        );

        // Overflowing offset + length
        let mut bad = base.clone();
        write_u64(&mut bad, HEADER_SIZE, u64::MAX - 15);
        assert_eq!(
            Ktx2Texture::parse(&bad),
            Err(Error::InvalidLevel {
                level: 0,
                reason: LevelError::OutOfBounds {
                    offset: u64::MAX - 15,
                    length: 64,
                    file_length: bad.len()
                }
            })
        );

        // Truncated payload
        let truncated = &base[..base.len() - 1];
        assert!(matches!(
            Ktx2Texture::parse(truncated),
            Err(Error::InvalidLevel {
                level: 0,
                reason: LevelError::OutOfBounds { .. }
            })
        ));

        // Overlapping mip levels (level 1 placed inside level 0)
        let mut bad = base.clone();
        let level0_offset = read_u64(&bad, HEADER_SIZE).unwrap();
        write_u64(&mut bad, HEADER_SIZE + LEVEL_ENTRY_SIZE, level0_offset);
        assert_eq!(Ktx2Texture::parse(&bad), Err(Error::OverlappingSections));
    }

    #[test]
    fn selects_prioritized_variants_or_none_for_glb_fallback() {
        let variants = [
            (CompressedFormat::Astc4x4UnormSrgb, "astc.ktx2"),
            (CompressedFormat::Bc7RgbaUnormSrgb, "bc7.ktx2"),
            (CompressedFormat::Etc2Rgba8UnormSrgb, "etc2.ktx2"),
        ];
        let formats = [
            CompressedFormat::Astc4x4UnormSrgb,
            CompressedFormat::Bc7RgbaUnormSrgb,
            CompressedFormat::Etc2Rgba8UnormSrgb,
        ];

        assert_eq!(
            select_variant(
                Features::TEXTURE_COMPRESSION_ASTC | Features::TEXTURE_COMPRESSION_BC,
                &variants
            ),
            Some((CompressedFormat::Astc4x4UnormSrgb, &"astc.ktx2"))
        );
        assert_eq!(
            select_variant(Features::TEXTURE_COMPRESSION_BC, &variants),
            Some((CompressedFormat::Bc7RgbaUnormSrgb, &"bc7.ktx2"))
        );
        assert_eq!(
            select_format(Features::TEXTURE_COMPRESSION_ETC2, &formats),
            Some(CompressedFormat::Etc2Rgba8UnormSrgb)
        );
        assert_eq!(select_variant(Features::empty(), &variants), None);
        assert_eq!(select_format(Features::empty(), &formats), None);
    }

    #[test]
    fn uploads_all_mips_to_gpu_device_and_rejects_missing_feature() {
        pollster::block_on(async {
            let instance = Instance::default();
            let Ok(adapter) = instance
                .request_adapter(&RequestAdapterOptions {
                    power_preference: PowerPreference::default(),
                    compatible_surface: None,
                    force_fallback_adapter: false,
                })
                .await
            else {
                return;
            };

            let candidates = [
                CompressedFormat::Bc7RgbaUnormSrgb,
                CompressedFormat::Astc4x4UnormSrgb,
                CompressedFormat::Etc2Rgba8UnormSrgb,
            ];
            let Some(chosen) = select_for_adapter(&adapter, &candidates) else {
                return;
            };
            assert!(supported_features(&adapter).contains(chosen.required_feature()));

            let ktx2 = build_ktx2(chosen, 16, 8, 5, &[0u8; 4], &[], true);

            // Upload succeeds with the required feature enabled.
            let (device, queue) = adapter
                .request_device(&DeviceDescriptor {
                    label: Some("Compressed texture test"),
                    required_features: chosen.required_feature(),
                    required_limits: Limits::downlevel_webgl2_defaults()
                        .using_resolution(adapter.limits()),
                    ..Default::default()
                })
                .await
                .expect("request device with compression feature");

            device.push_error_scope(ErrorFilter::Validation);
            let uploaded = upload_ktx2(&device, &queue, &ktx2, Some("synthetic ktx2"))
                .expect("compressed upload must succeed");
            queue.submit(std::iter::empty());
            let _ = device.poll(wgpu::PollType::Poll);
            let validation_error = device.pop_error_scope().await;
            assert!(
                validation_error.is_none(),
                "unexpected wgpu validation error: {validation_error:?}"
            );
            assert_eq!(uploaded.format, chosen);
            assert_eq!(uploaded.width, 16);
            assert_eq!(uploaded.height, 8);
            assert_eq!(uploaded.mip_level_count, 5);
            assert_eq!(uploaded.uploaded_bytes, 128 + 32 + 16 + 16 + 16);
            assert_eq!(uploaded.texture.format(), chosen.wgpu_format());
            assert_eq!(uploaded.texture.mip_level_count(), 5);
            assert_eq!(
                uploaded.texture.size(),
                Extent3d {
                    width: 16,
                    height: 8,
                    depth_or_array_layers: 1,
                }
            );

            // Without the required feature, upload returns UnsupportedFeature cleanly.
            let (plain_device, plain_queue) = adapter
                .request_device(&DeviceDescriptor {
                    label: Some("Plain device without compression"),
                    required_features: Features::empty(),
                    required_limits: Limits::downlevel_webgl2_defaults()
                        .using_resolution(adapter.limits()),
                    ..Default::default()
                })
                .await
                .expect("request plain device");

            let err = upload_ktx2(&plain_device, &plain_queue, &ktx2, None)
                .err()
                .expect("missing feature must fail");
            assert_eq!(err, Error::UnsupportedFeature(chosen.required_feature()));
        });
    }
}
