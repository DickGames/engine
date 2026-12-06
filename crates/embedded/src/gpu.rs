//! Device selection shared by the standard renderer and custom passes on embedded surfaces.
use wgpu::*;

pub struct GraphicsDevice {
    pub adapter: Adapter,
    pub device: Device,
    pub queue: Queue,
    pub format: TextureFormat,
}

impl GraphicsDevice {
    pub async fn open(
        instance: &Instance,
        surface: Option<&Surface<'_>>,
        power: PowerPreference,
    ) -> Result<Self, String> {
        Self::open_inner(instance, surface, power, false, false).await
    }
    /// Request compute limits only on adapters that support the Hi-Z path.
    /// The same call retains downlevel limits on WebGL2.
    pub async fn open_with_hiz(
        instance: &Instance,
        surface: Option<&Surface<'_>>,
        power: PowerPreference,
    ) -> Result<Self, String> {
        Self::open_inner(instance, surface, power, true, false).await
    }
    /// Optional timestamps for diagnostics. Unsupported adapters still render.
    pub async fn open_profiled(
        instance: &Instance,
        surface: Option<&Surface<'_>>,
        power: PowerPreference,
        trace: bool,
    ) -> Result<Self, String> {
        Self::open_inner(instance, surface, power, false, trace).await
    }
    async fn open_inner(
        instance: &Instance,
        surface: Option<&Surface<'_>>,
        power: PowerPreference,
        hiz: bool,
        trace: bool,
    ) -> Result<Self, String> {
        let adapter = instance
            .request_adapter(&RequestAdapterOptions {
                power_preference: power,
                compatible_surface: surface,
                force_fallback_adapter: false,
            })
            .await
            .map_err(|e| e.to_string())?;
        let (device, queue) = adapter
            .request_device(&DeviceDescriptor {
                label: Some("Game renderer"),
                required_features: if trace {
                    adapter.features() & Features::TIMESTAMP_QUERY
                } else {
                    Features::empty()
                },
                required_limits: if hiz {
                    crate::hiz::limits(&adapter)
                } else {
                    Limits::downlevel_webgl2_defaults().using_resolution(adapter.limits())
                },
                ..Default::default()
            })
            .await
            .map_err(|e| e.to_string())?;
        let format = match surface {
            Some(s) => {
                let caps = s.get_capabilities(&adapter);
                caps.formats
                    .iter()
                    .copied()
                    .find(TextureFormat::is_srgb)
                    .or_else(|| caps.formats.first().copied())
                    .ok_or("No renderable surface format")?
            }
            None => TextureFormat::Rgba8UnormSrgb,
        };
        Ok(Self {
            adapter,
            device,
            queue,
            format,
        })
    }
}

/// Acquire a frame, restoring the surface on resize or swapchain loss.
/// A transient timeout skips this presentation; permanent device errors propagate.
pub fn acquire(
    surface: &Surface<'_>,
    configure: impl FnOnce(),
) -> Result<Option<SurfaceTexture>, String> {
    let result = match surface.get_current_texture() {
        Err(SurfaceError::Lost | SurfaceError::Outdated) => {
            configure();
            surface.get_current_texture()
        }
        other => other,
    };
    match result {
        Ok(frame) => Ok(Some(frame)),
        Err(SurfaceError::Timeout | SurfaceError::Lost | SurfaceError::Outdated) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// Add the SDK's depth comparison filter to a custom material shader.
pub fn shadow_shader(source: &str) -> wgpu::ShaderModuleDescriptor<'_> {
    wgpu::ShaderModuleDescriptor {
        label: Some("Surface with filtered shadows"),
        source: wgpu::ShaderSource::Wgsl(
            format!("{}\n{source}", include_str!("shadow.wgsl")).into(),
        ),
    }
}

/// Reuse a vertex allocation for a changing triangle list. Empty updates hide it.
#[derive(Default)]
pub struct DynamicTriangles {
    buffer: Option<Buffer>,
    count: u32,
}
impl DynamicTriangles {
    /// Supply tightly packed vertices matching the active pipeline.
    pub fn upload<V: bytemuck::Pod>(&mut self, device: &Device, queue: &Queue, vertices: &[V]) {
        self.count = u32::try_from(vertices.len()).expect("vertex count");
        if vertices.is_empty() {
            return;
        }
        let bytes = bytemuck::cast_slice(vertices);
        assert_eq!(bytes.len() % 4, 0);
        let size = bytes.len() as u64;
        if self.buffer.as_ref().map_or(true, |b| b.size() < size) {
            self.buffer = Some(
                device.create_buffer(&BufferDescriptor {
                    label: Some("Dynamic triangles"),
                    size: size
                        .next_power_of_two()
                        .min(device.limits().max_buffer_size),
                    usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
                    mapped_at_creation: false,
                }),
            );
        }
        queue.write_buffer(self.buffer.as_ref().unwrap(), 0, bytes);
    }
    pub fn draw<'a>(&'a self, pass: &mut RenderPass<'a>) {
        if self.count > 0 {
            pass.set_vertex_buffer(0, self.buffer.as_ref().unwrap().slice(..));
            pass.draw(0..self.count, 0..1);
        }
    }
}
