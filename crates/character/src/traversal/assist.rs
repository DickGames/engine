//! Input policy only. A successful hold requests the same verified crossing as a button.
use super::Crossing;

#[derive(Default, Clone, Copy)]
pub struct VaultAssist {
    target: Option<([f32; 3], [f32; 2])>,
    held: u16,
}

impl VaultAssist {
    /// Call once per simulation tick. Pass None whenever manual steering, free
    /// hands, a clear landing or permission to use the assist is lost.
    pub fn tick(&mut self, route: Option<Crossing>, intent: [f32; 2], ticks: u16) -> bool {
        let [x, z] = intent;
        let Some(r) = route.filter(|r| {
            let [a, b] = r.direction;
            r.vault() && !r.from_water && x.hypot(z) > 0. && x * a + z * b >= 0.9 * x.hypot(z)
        }) else {
            *self = Self::default();
            return false;
        };
        let grip = r.grip();
        if !self.target.is_some_and(|(g, n)| {
            (g[0] - grip[0]).hypot(g[2] - grip[2]) < 0.18
                && (g[1] - grip[1]).abs() < 0.04
                && n[0] * r.direction[0] + n[1] * r.direction[1] > 0.98
        }) {
            self.target = Some((grip, r.direction));
            self.held = 0;
        }
        self.held = self.held.saturating_add(1);
        if self.held < ticks {
            return false;
        }
        *self = Self::default();
        true
    }
}

#[test]
fn sustained_input_must_match_one_safe_vault() {
    use super::Ledge;
    let mut r = Crossing::from_ledge(
        [0.; 3],
        Ledge {
            direction: [1., 0.],
            distance: 0.3,
            top: 0.7,
            landing: [0.9, 0., 0.],
        },
    );
    let mut a = VaultAssist::default();
    let dir = [1., 0.];
    for _ in 0..17 {
        assert!(!a.tick(Some(r), dir, 18))
    }
    assert!(!a.tick(None, dir, 18));
    assert!(!a.tick(Some(r), dir, 18));
    for _ in 0..20 {
        assert!(!a.tick(Some(r), [0., 1.], 18))
    }
    for _ in 0..17 {
        assert!(!a.tick(Some(r), dir, 18))
    }
    r.start[2] += 0.4;
    for _ in 0..17 {
        assert!(!a.tick(Some(r), dir, 18))
    }
    assert!(a.tick(Some(r), dir, 18));
    r.from_water = true;
    assert!(!a.tick(Some(r), dir, 1));
    r.from_water = false;
    r.landing[1] = r.top;
    assert!(!a.tick(Some(r), dir, 1));
}
