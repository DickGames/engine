use glam::{Mat4, Vec2, Vec3};

pub const SECTION_WGSL: &str = include_str!("sections.wgsl");
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    Off,
    #[default]
    Smart,
    Oval,
    Cutaway,
}

/// Up to three simultaneously obstructing sections, plus a fading predecessor.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
#[repr(C)]
pub struct Mask {
    pub oval: [f32; 4], // NDC centre and radii
    pub ids: [f32; 4],
    pub opacity: [f32; 4], // fraction removed
    pub whole: bool,
    pub rounded: bool,
    pub hint: bool,
}
impl Mask {
    pub fn hides(&self, id: u16, ndc: Vec2) -> bool {
        id != 0
            && self
                .ids
                .iter()
                .zip(self.opacity)
                .any(|(&k, a)| k == id as f32 && a >= 0.5)
            && (self.whole || {
                let q = (ndc - Vec2::new(self.oval[0], self.oval[1]))
                    / Vec2::new(self.oval[2], self.oval[3]);
                if self.rounded {
                    Vec2::new(q.x / 2.3, q.y.min(0.) / 1.06).length() < 1.
                } else {
                    q.length() < 1.
                }
            })
    }
}
#[derive(Default)]
pub struct Visibility {
    pub mask: Mask,
    pending: Vec<u16>,
    active: Vec<u16>,
    elapsed: f32,
    last: Option<Vec3>,
    mode: Mode,
}
fn enough(rays: &[(bool, Option<Vec<u16>>)], removed: &[u16]) -> bool {
    let (mut h, mut b, mut n) = (0, 0, 0);
    for (head, ray) in rays {
        let clear = ray
            .as_ref()
            .is_some_and(|v| v.iter().all(|k| removed.contains(k)));
        if *head {
            h += clear as usize
        } else {
            n += 1;
            b += clear as usize
        }
    }
    h >= 2 || (n > 0 && 2 * b >= n)
}
fn choose(rays: &[(bool, Option<Vec<u16>>)], active: &[u16]) -> Vec<u16> {
    if enough(rays, &[]) {
        return vec![];
    }
    let mut sets = vec![Vec::new()];
    for (_, r) in rays {
        let Some(ids) = r else { continue };
        if ids.is_empty() || ids.len() > 3 {
            continue;
        }
        for i in 0..sets.len() {
            let mut s = sets[i].clone();
            s.extend(ids);
            s.sort_unstable();
            s.dedup();
            if s.len() <= 3 && !sets.contains(&s) {
                sets.push(s)
            }
        }
    }
    sets.into_iter()
        .filter(|s| enough(rays, s))
        .min_by_key(|s| (s.len(), s.iter().filter(|id| !active.contains(id)).count()))
        .unwrap_or_default()
}
impl Visibility {
    pub fn changing(&self) -> bool {
        self.pending != self.active || self.mask.opacity.iter().any(|&a| a > 0. && a < 1.)
    }
    /// Probe the original uncut scene. Return None for fixed blockers. The host
    /// supplies the animated head and the lowest body point, including seated poses.
    pub fn update(
        &mut self,
        mode: Mode,
        dt: f32,
        view: Mat4,
        head: Vec3,
        feet: Vec3,
        mut trace: impl FnMut(Vec3) -> Option<Vec<u16>>,
    ) -> Mask {
        if mode == Mode::Off
            || self.mode != mode
            || self.last.is_some_and(|p| p.distance(head) > 2.)
        {
            *self = Self::default();
        }
        if mode == Mode::Off {
            return self.mask;
        }
        self.mode = mode;
        self.last = Some(head);
        let right = view.row(0).truncate().normalize_or_zero();
        let project = |p: Vec3| {
            let v = view * p.extend(1.);
            (v.w > 0.001 && v.z >= 0. && v.z <= v.w).then(|| v.truncate().truncate() / v.w)
        };
        let mut rays = Vec::with_capacity(11);
        let mut probe = |rays: &mut Vec<_>, p: Vec3, is_head| {
            if project(p).is_some_and(|v| v.abs().max_element() <= 1.) {
                rays.push((is_head, trace(p)))
            }
        };
        for x in [0., -0.105, 0.105] {
            probe(&mut rays, head + x * right, true)
        }
        if !enough(&rays, &[]) {
            for (t, w) in [(0.83, 0.18), (0.68, 0.13), (0.46, 0.13), (0.19, 0.095)] {
                for side in [-w, w] {
                    probe(&mut rays, feet.lerp(head, t) + right * side, false)
                }
            }
        }
        let Some((a, b)) = project(head + Vec3::Y * 0.23).zip(project(feet)) else {
            *self = Self::default();
            return self.mask;
        };
        let mid = (a + b) * 0.5;
        let scale = project(head + right * 0.51).map_or(0.15, |p| (p.x - a.x).abs());
        let aspect = view.row(1).truncate().length() / view.row(0).truncate().length().max(0.001);
        self.mask.oval = [
            mid.x,
            mid.y,
            ((a.x - b.x).abs() * 0.6 + scale).clamp(0.025, 0.60),
            ((a.y - b.y).abs() * 0.63 + 0.28 * scale * aspect).max(0.05),
        ];
        self.mask.whole = mode == Mode::Cutaway;
        self.mask.rounded = mode == Mode::Smart;
        let want = choose(&rays, &self.active);
        // Only draw the silhouette when permanent scenery still obscures the subject.
        self.mask.hint = !rays.is_empty() && !enough(&rays, &want);
        self.advance(want, dt);
        self.mask
    }
    fn advance(&mut self, want: Vec<u16>, dt: f32) {
        let dt = dt.clamp(0., 0.08);
        if want != self.pending {
            self.pending = want;
            self.elapsed = 0.
        }
        self.elapsed += dt;
        if self.pending.is_empty() || self.elapsed >= 0.15 {
            self.active.clone_from(&self.pending)
        }
        for id in &self.active {
            if !self.mask.ids.contains(&(*id as f32)) {
                let i = (0..4)
                    .filter(|&i| !self.active.contains(&(self.mask.ids[i] as u16)))
                    .min_by(|&i, &j| self.mask.opacity[i].total_cmp(&self.mask.opacity[j]))
                    .unwrap();
                self.mask.ids[i] = *id as f32;
                self.mask.opacity[i] = 0.;
            }
        }
        for i in 0..4 {
            let a = &mut self.mask.opacity[i];
            if self.active.contains(&(self.mask.ids[i] as u16)) {
                *a = (*a + dt / 0.14).min(1.)
            } else {
                *a = (*a - dt / 0.20).max(0.);
                if *a == 0. {
                    self.mask.ids[i] = 0.
                }
            }
        }
    }
}
#[test]
fn preserve_visible_subject_and_fixed_objects() {
    let mut r = vec![(true, Some(vec![7])); 3];
    r.extend(vec![(false, Some(vec![7, 8])); 8]);
    assert_eq!(choose(&r, &[]), [7]);
    r[0].1 = Some(vec![]);
    r[1].1 = Some(vec![]);
    assert!(choose(&r, &[]).is_empty());
    for v in &mut r[..3] {
        v.1 = None
    }
    assert_eq!(choose(&r, &[]), [7, 8]);
    for v in &mut r[3..7] {
        v.1 = Some(vec![])
    }
    assert!(choose(&r, &[]).is_empty());
    assert!(choose(&[], &[]).is_empty());
}
#[test]
fn transient_and_return() {
    let mut v = Visibility::default();
    for _ in 0..6 {
        v.advance(vec![1], 0.02)
    }
    assert_eq!(v.mask.ids, [0.; 4]);
    for _ in 0..15 {
        v.advance(vec![1], 0.02)
    }
    assert_eq!(v.mask.opacity[0], 1.);
    for _ in 0..12 {
        v.advance(vec![], 0.02)
    }
    assert_eq!(v.mask.ids, [0.; 4]);
}

/// Match exported triangles against authored oriented parts, independent of
/// material batching. A triangle must fit entirely in one part.
#[derive(Default)]
pub struct Parts(std::collections::HashMap<(i32, i32), Vec<Part>>);
#[derive(Clone, Copy)]
struct Part {
    id: u16,
    center: Vec3,
    half: Vec3,
    x: Vec3,
}
impl Parts {
    /// Build a material-independent index. Closed bases take precedence at
    /// the seam shared by the permanent top face and the removable wall.
    /// Group order defines stable one-based IDs. Zero always means permanent.
    pub fn architecture(bases: &[[f32; 7]], groups: &[Vec<[f32; 7]>]) -> Self {
        assert!(groups.len() <= 32767);
        let mut index = Self::default();
        for (id, parts) in std::iter::once(bases)
            .chain(groups.iter().map(Vec::as_slice))
            .enumerate()
        {
            for &[x, y, z, w, h, d, yaw] in parts {
                index.insert_box(id as u16, Vec3::new(x, y, z), Vec3::new(w, h, d), yaw);
            }
        }
        index
    }
    /// Insert owner boxes before removable sections. This protects shared
    /// seams and keeps furniture in its building even against a cut wall.
    pub fn owned_architecture(owners: &[(u16, Vec<[f32; 7]>)], groups: &[Vec<[f32; 7]>]) -> Self {
        assert!(groups.len() <= 32767);
        let mut index = Self::default();
        for (id, parts) in owners
            .iter()
            .map(|(id, v)| (*id, v))
            .chain(groups.iter().enumerate().map(|(i, v)| ((i + 1) as u16, v)))
        {
            for &[x, y, z, w, h, d, yaw] in parts {
                index.insert(id, Vec3::new(x, y, z), Vec3::new(w, h, d), yaw);
            }
        }
        index
    }
    pub fn insert(&mut self, id: u16, center: Vec3, size: Vec3, yaw: f32) {
        assert!(id > 0);
        self.insert_box(id, center, size, yaw);
    }
    fn insert_box(&mut self, id: u16, center: Vec3, size: Vec3, yaw: f32) {
        assert!(
            id <= 32767
                && center.is_finite()
                && size.is_finite()
                && size.min_element() > 0.
                && yaw.is_finite()
        );
        let (s, c) = yaw.sin_cos();
        let part = Part {
            id,
            center,
            half: size * 0.5 + Vec3::splat(0.012),
            x: Vec3::new(c, 0., -s),
        };
        let r = part.half.length();
        for x in ((center.x - r) / 4.).floor() as i32..=((center.x + r) / 4.).floor() as i32 {
            for z in ((center.z - r) / 4.).floor() as i32..=((center.z + r) / 4.).floor() as i32 {
                self.0.entry((x, z)).or_default().push(part)
            }
        }
    }
    pub fn section(&self, tri: [[f32; 3]; 3]) -> u16 {
        let key = (
            (tri[0][0] / 4.).floor() as i32,
            (tri[0][2] / 4.).floor() as i32,
        );
        let Some(parts) = self.0.get(&key) else {
            return 0;
        };
        for p in parts {
            if tri.iter().all(|v| {
                let d = Vec3::from(*v) - p.center;
                d.y.abs() <= p.half.y
                    && d.dot(p.x).abs() <= p.half.x
                    && (d.z * p.x.x - d.x * p.x.z).abs() <= p.half.z
            }) {
                return p.id;
            }
        }
        0
    }
}
#[test]
fn both_faces_share_a_section_but_adjacent_furniture_stays() {
    let mut p = Parts::default();
    p.insert(9, Vec3::ZERO, Vec3::new(4., 3., 0.2), 0.);
    for z in [-0.1, 0.1] {
        assert_eq!(p.section([[0., 0., z], [1., 1., z], [1., 0., z]]), 9)
    }
    assert_eq!(p.section([[0., 0., 0.], [1., 1., 0.4], [1., 0., 0.4]]), 0)
}

#[test]
fn open_top_and_hint() {
    let mut m = Mask {
        rounded: true,
        oval: [0., 0., 0.2, 0.3],
        ids: [1., 0., 0., 0.],
        opacity: [1.; 4],
        ..Default::default()
    };
    assert!(m.hides(1, Vec2::Y));
    assert!(!m.hides(1, -Vec2::Y));
    assert!(!m.hides(2, Vec2::ZERO));
    m.rounded = false;
    assert!(!m.hides(1, Vec2::Y));
    let mut v = Visibility::default();
    let h = Vec3::new(0., 0.7, 0.5);
    let f = Vec3::new(0., -0.7, 0.5);
    assert!(
        !v.update(Mode::Smart, 0.03, Mat4::IDENTITY, h, f, |p| if p.y > 0.6 {
            Some(vec![])
        } else {
            None
        })
        .hint
    );
    assert!(
        v.update(Mode::Smart, 0.03, Mat4::IDENTITY, h, f, |_| None)
            .hint
    );
    assert!(
        !v.update(Mode::Smart, 0.03, Mat4::IDENTITY, h, f, |_| Some(vec![7]))
            .hint
    );
}

impl Mask {
    /// Gate the world-space room cut on actual obstruction. Use one fade for
    /// all architectural layers, including neighbouring walls under a roof.
    pub fn room_cut(&self, center: Vec3, radius: f32) -> (super::Reveal, f32) {
        let amount = self.opacity.into_iter().fold(0.0_f32, f32::max);
        if amount <= 0. {
            return (super::Reveal::default(), 0.);
        }
        (super::Reveal(center.extend(radius).to_array()), amount)
    }
}
#[test]
fn room_cut_tracks_obstruction() {
    let mut mask = Mask::default();
    assert_eq!(mask.room_cut(Vec3::Y, 1.).0 .0, [0.; 4]);
    mask.opacity = [0., 0.7, 0.3, 0.];
    let (cut, fade) = mask.room_cut(Vec3::Y, 1.);
    assert_eq!(fade, 0.7);
    assert_eq!(cut.0, [0., 1., 0., 1.]);
}

#[test]
fn wall_cap_survives_section_switch() {
    let p = Parts::architecture(
        &[[0., 0.16, 0., 2., 0.32, 0.2, 0.]],
        &[vec![[0., 1.32, 0., 2., 2., 0.2, 0.]]],
    );
    assert_eq!(
        p.section([[0., 0.32, 0.], [1., 0.32, 0.], [0., 0.32, 0.1]]),
        0
    );
    assert_eq!(
        p.section([[0., 0.32, 0.1], [1., 0.32, 0.1], [0., 2., 0.1]]),
        1
    );
}
