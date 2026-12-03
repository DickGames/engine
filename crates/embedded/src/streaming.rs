use glam::{Mat4, Vec2, Vec3, Vec4};

/// XZ streaming distances and the vertical extent used for camera prefetch.
#[derive(Clone, Copy)]
pub struct StreamingPolicy {
    pub prefetch: f32,
    pub retain: f32,
    pub max_pending: usize,
    pub vertical_bounds: [f32; 2],
    pub view_prefetch_margin: f32,
    pub view_retain_margin: f32,
    pub retry_seconds: f32,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Absent,
    Pending,
    Resident,
    Retry(f32),
}
struct Region {
    bounds: [f32; 4],
    state: State,
}
impl Region {
    // Test the district volume against the six WebGPU clip planes. Extra space
    // around the walking bounds covers overhanging roofs and preloads at the edges.
    fn in_view(&self, planes: &[Vec4; 6], margin: f32, vertical: [f32; 2]) -> bool {
        let [left, back, right, front] = self.bounds;
        let centre = Vec3::new(
            (left + right) * 0.5,
            (vertical[0] + vertical[1]) * 0.5,
            (back + front) * 0.5,
        );
        let extent = Vec3::new(
            (right - left) * 0.5 + margin,
            (vertical[1] - vertical[0]) * 0.5,
            (front - back) * 0.5 + margin,
        );
        planes
            .iter()
            .all(|plane| plane.dot(centre.extend(1.)) + plane.truncate().abs().dot(extent) >= 0.)
    }
    fn distance(&self, p: Vec2) -> f32 {
        let [l, b, r, f] = self.bounds;
        Vec2::new(
            (l - p.x).max(p.x - r).max(0.),
            (b - p.y).max(p.y - f).max(0.),
        )
        .length_squared()
    }
}

pub struct Paging {
    policy: StreamingPolicy,
    regions: Vec<Region>,
    clock: f32,
    pub blocked: bool,
}
impl Paging {
    pub fn new(policy: StreamingPolicy) -> Self {
        Self {
            policy,
            regions: Vec::new(),
            clock: 0.,
            blocked: false,
        }
    }

    pub fn enable(&mut self, bounds: impl IntoIterator<Item = [f32; 4]>) -> bool {
        if !self.regions.is_empty() {
            return false;
        }
        let regions: Vec<_> = bounds
            .into_iter()
            .map(|bounds| Region {
                bounds,
                state: State::Absent,
            })
            .collect();
        if regions.is_empty()
            || regions.iter().any(|region| {
                let [l, b, r, f] = region.bounds;
                !region.bounds.iter().all(|v| v.is_finite()) || l >= r || b >= f
            })
        {
            return false;
        }
        self.regions = regions;
        true
    }

    pub fn resident_count(&self) -> usize {
        self.regions
            .iter()
            .filter(|r| r.state == State::Resident)
            .count()
    }
    pub fn tick(&mut self, dt: f32, p: Vec2, check_boundary: bool) {
        self.clock += dt;
        if check_boundary {
            self.blocked = self.missing_at(p);
        }
    }
    fn missing_at(&self, p: Vec2) -> bool {
        self.regions
            .iter()
            .any(|r| r.state != State::Resident && r.distance(p) == 0.)
    }
    pub fn allow(&mut self, p: Vec2) -> bool {
        let missing = self.missing_at(p);
        self.blocked |= missing;
        !missing
    }
    // Positive actions request index+1, negative actions cancel or evict it.
    pub fn next(&mut self, p: Vec2, view: Option<Mat4>) -> i32 {
        let planes = view.map(|view| {
            let [x, y, z, w] = view.transpose().to_cols_array_2d().map(Vec4::from_array);
            [w + x, w - x, w + y, w - y, z, w - z]
        });
        if let Some((i, r)) = self.regions.iter_mut().enumerate().find(|(_, r)| {
            r.state != State::Absent
                && r.distance(p) > self.policy.retain.powi(2)
                && !planes.as_ref().is_some_and(|v| {
                    r.in_view(
                        v,
                        self.policy.view_retain_margin,
                        self.policy.vertical_bounds,
                    )
                })
        }) {
            r.state = State::Absent;
            return -(i as i32 + 1);
        }
        if self
            .regions
            .iter()
            .filter(|r| r.state == State::Pending)
            .count()
            >= self.policy.max_pending
        {
            return 0;
        }
        let closest = self
            .regions
            .iter()
            .enumerate()
            .filter_map(|(i, r)| {
                if r.state != State::Absent && !matches!(r.state,State::Retry(at) if at<=self.clock)
                {
                    return None;
                }
                let distance = r.distance(p);
                (distance <= self.policy.prefetch.powi(2)
                    || planes.as_ref().is_some_and(|v| {
                        r.in_view(
                            v,
                            self.policy.view_prefetch_margin,
                            self.policy.vertical_bounds,
                        )
                    }))
                .then_some((i, distance))
            })
            .min_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((i, _)) = closest {
            self.regions[i].state = State::Pending;
            return i as i32 + 1;
        }
        0
    }
    pub fn pending(&self, id: usize) -> bool {
        self.regions
            .get(id)
            .is_some_and(|r| r.state == State::Pending)
    }
    pub fn finish(&mut self, id: usize, ok: bool) {
        if self.pending(id) {
            self.regions[id].state = if ok {
                State::Resident
            } else {
                State::Retry(self.clock + self.policy.retry_seconds)
            };
        }
    }
}
