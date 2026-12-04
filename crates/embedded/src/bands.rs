//! Prefix draws for orthographic scenes. Supply descending object diameters.
use glam::Mat4;
pub fn detail(
    view: Mat4,
    height: u32,
    previous: usize,
    diameters: &[f32],
    enter: f32,
    exit: f32,
) -> usize {
    let scale = view.row(1).truncate().length() * height as f32 * 0.5;
    diameters
        .iter()
        .enumerate()
        .take_while(|&(i, d)| scale * d > if previous > i { exit } else { enter })
        .count()
}
/// Group contiguous objects by band in one mapped upload. Each entry is
/// (exclusive vertex end, band). The returned prefix ends are draw counts.
/// Panics for unordered, incomplete or out-of-range input.
pub fn upload<V: bytemuck::Pod, const N: usize>(
    device: &wgpu::Device,
    vertices: &[V],
    bands: &[(usize, usize)],
) -> (wgpu::Buffer, [u32; N]) {
    assert!(N > 0 && vertices.len() <= u32::MAX as usize);
    let mut counts = [0usize; N];
    let mut start = 0;
    for &(end, band) in bands {
        assert!(end >= start && end <= vertices.len() && band < N);
        counts[band] += end - start;
        start = end;
    }
    assert_eq!(start, vertices.len());
    let mut offsets = [0usize; N];
    let mut end = 0;
    let ends = counts.map(|count| {
        end += count;
        end as u32
    });
    for band in 1..N {
        offsets[band] = ends[band - 1] as usize;
    }
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Static detail bands"),
        size: (std::mem::size_of_val(vertices) as u64)
            .max(4)
            .next_multiple_of(4),
        usage: wgpu::BufferUsages::VERTEX,
        mapped_at_creation: true,
    });
    {
        let mut mapping = buffer.slice(..).get_mapped_range_mut();
        let stride = std::mem::size_of::<V>();
        let mut start = 0;
        for &(end, band) in bands {
            let offset = offsets[band];
            offsets[band] += end - start;
            mapping[offset * stride..offsets[band] * stride]
                .copy_from_slice(bytemuck::cast_slice(&vertices[start..end]));
            start = end;
        }
    }
    buffer.unmap();
    (buffer, ends)
}
#[test]
fn hysteresis_preserves_the_previous_band() {
    let levels = [0.07, 0.03];
    assert_eq!(detail(Mat4::IDENTITY, 100, 0, &levels, 4., 3.), 0);
    assert_eq!(detail(Mat4::IDENTITY, 100, 2, &levels, 4., 3.), 1);
}
