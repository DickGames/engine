//! Optional pass timestamps. Never wait for a mapping on the render thread.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
};
use wgpu::*;

struct Slot {
    read: Buffer,
    district: Option<String>,
    status: Arc<AtomicU8>,
    tag: Option<(u32, f64, bool)>,
}
pub(crate) struct Timer {
    queries: QuerySet,
    resolve: Buffer,
    slots: Vec<Slot>,
    period: f64,
    next: Option<(u32, f64, Option<String>)>,
    samples: VecDeque<Value>,
    invalid: u64,
    skipped: u64,
    dropped: u64,
}
fn durations(t: &[u64], shadow: bool, period: f64) -> Option<(f64, f64, f64)> {
    if !(period.is_finite() && period > 0.) || t.len() != 4 {
        return None;
    }
    let ms = |a: u64, b: u64| b.checked_sub(a).map(|v| v as f64 * period / 1e6);
    let forward = ms(t[2], t[3])?;
    if !shadow {
        return Some((forward, 0., forward));
    }
    // Separate passes may overlap on a tiled GPU. Report their enclosing span.
    Some((
        ms(t[0].min(t[2]), t[1].max(t[3]))?,
        ms(t[0], t[1])?,
        forward,
    ))
}
impl Timer {
    pub fn new(device: &Device, queue: &Queue) -> Option<Self> {
        if !device.features().contains(Features::TIMESTAMP_QUERY) {
            return None;
        }
        let buffer = |usage| {
            device.create_buffer(&BufferDescriptor {
                label: Some("GPU timestamps"),
                size: 32,
                usage,
                mapped_at_creation: false,
            })
        };
        Some(Self {
            queries: device.create_query_set(&QuerySetDescriptor {
                label: Some("Shadow and forward"),
                ty: QueryType::Timestamp,
                count: 4,
            }),
            resolve: buffer(BufferUsages::QUERY_RESOLVE | BufferUsages::COPY_SRC),
            slots: (0..8)
                .map(|_| Slot {
                    read: buffer(BufferUsages::COPY_DST | BufferUsages::MAP_READ),
                    status: Arc::new(AtomicU8::new(0)),
                    tag: None,
                    district: None,
                })
                .collect(),
            period: queue.get_timestamp_period() as f64,
            next: None,
            samples: VecDeque::new(),
            invalid: 0,
            skipped: 0,
            dropped: 0,
        })
    }
    pub fn tag(&mut self, frame: u32, tick: f64, district: Option<String>) {
        self.next = Some((frame, tick, district))
    }
    fn poll(&mut self) {
        for slot in &mut self.slots {
            let Some((frame, tick, shadow)) = slot.tag else {
                continue;
            };
            let status = slot.status.swap(0, Ordering::AcqRel);
            if status == 0 {
                continue;
            }
            slot.tag = None;
            if status != 1 {
                self.invalid += 1;
                continue;
            }
            let times = {
                let data = slot.read.slice(..).get_mapped_range();
                let words: Vec<_> = data
                    .chunks_exact(8)
                    .map(|b| u64::from_le_bytes(b.try_into().unwrap()))
                    .collect();
                durations(&words, shadow, self.period)
            };
            slot.read.unmap();
            if let Some((ms, shadow_ms, forward_ms)) = times {
                let sample = json!({"frame":frame,"tick":tick,"district":slot.district.take(),"ms":ms,"shadowMs":shadow.then_some(shadow_ms),"forwardMs":forward_ms});
                let i = self
                    .samples
                    .partition_point(|v| v["frame"].as_u64().unwrap() <= frame as u64);
                self.samples.insert(i, sample);
                if self.samples.len() > 1024 {
                    self.samples.pop_front();
                    self.dropped += 1;
                }
            } else {
                self.invalid += 1;
            }
        }
    }
    pub fn begin(&mut self, shadow: bool) -> Option<usize> {
        let (frame, tick, district) = self.next.take()?;
        self.poll();
        let Some(i) = self.slots.iter().position(|s| s.tag.is_none()) else {
            self.skipped += 1;
            return None;
        };
        self.slots[i].district = district;
        self.slots[i].tag = Some((frame, tick, shadow));
        Some(i)
    }
    pub fn writes(&self, first: u32) -> RenderPassTimestampWrites<'_> {
        RenderPassTimestampWrites {
            query_set: &self.queries,
            beginning_of_pass_write_index: Some(first),
            end_of_pass_write_index: Some(first + 1),
        }
    }
    pub fn resolve(&self, i: usize, encoder: &mut CommandEncoder) {
        let first = if self.slots[i].tag.unwrap().2 { 0 } else { 2 };
        encoder.resolve_query_set(&self.queries, first..4, &self.resolve, 0);
        encoder.copy_buffer_to_buffer(
            &self.resolve,
            0,
            &self.slots[i].read,
            first as u64 * 8,
            (4 - first) as u64 * 8,
        );
    }
    pub fn submitted(&self, i: usize) {
        let status = self.slots[i].status.clone();
        self.slots[i]
            .read
            .slice(..)
            .map_async(MapMode::Read, move |result| {
                status.store(if result.is_ok() { 1 } else { 2 }, Ordering::Release);
            });
    }
    pub fn report(&mut self) -> Value {
        self.poll();
        json!({"source":"pass-timestamps","samples":self.samples,"invalid":self.invalid,"skipped":self.skipped,"dropped":self.dropped,
            "pending":self.slots.iter().filter(|s|s.tag.is_some()).count()})
    }
}
#[test]
fn timestamp_ranges() {
    assert_eq!(
        durations(&[9, 1, 100, 200], false, 2.),
        Some((0.0002, 0., 0.0002))
    );
    assert_eq!(
        durations(&[10, 30, 20, 50], true, 1e6),
        Some((40., 20., 30.))
    );
    assert_eq!(durations(&[1, 0, 20, 50], true, 1.), None);
    assert_eq!(durations(&[0, 0, 50, 20], false, 1.), None);
}
