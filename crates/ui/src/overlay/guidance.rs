//! Device-independent HUD timing. Hosts supply monotonic milliseconds and
//! eligible lessons in priority order (lowest bit first). Persist completed
//! bits per control scheme. Expiry only silences a lesson for this visit.
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[derive(Default)]
pub struct Guidance {
    completed: u32,
    quiet: u32,
    current: u32,
    since: f64,
    next: f64,
    restore: f64,
    last: Option<f64>,
    fade: f32,
    reveal_until: f64,
}
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl Guidance {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(completed: u32) -> Self {
        Self {
            completed,
            ..Self::default()
        }
    }
    /// Keep a hidden shortcut strip reachable while the pointer approaches
    /// its actual bounds. Hosts retain keyboard focus even at zero opacity.
    pub fn reveal_strip(&mut self, now: f64, always: bool, distance: f32) -> bool {
        if distance <= 48. {
            self.reveal_until = now + 650.;
        }
        always || now < self.reveal_until
    }
    pub fn completed(&self) -> u32 {
        self.completed
    }
    pub fn learn(&mut self, mask: u32) {
        self.completed |= mask;
    }
    pub fn dismiss(&mut self) {
        self.learn(self.current);
    }
    pub fn lesson(&mut self, now: f64, available: u32, paused: bool) -> u32 {
        if paused {
            self.current = 0;
            return 0;
        }
        if self.current != 0 && now - self.since >= 8500. {
            self.quiet |= self.current;
        }
        let candidates = available & !(self.completed | self.quiet);
        let first = candidates & candidates.wrapping_neg();
        if self.current != 0 && self.current != first {
            self.current = 0;
            self.next = now + 650.;
        }
        if self.current == 0 && first != 0 && now >= self.next {
            self.current = first;
            self.since = now;
        }
        self.current
    }
    /// Secondary chrome only. Focus and open surfaces always win.
    pub fn opacity(&mut self, now: f64, moving: bool, reveal: bool, reduced: bool) -> f32 {
        if moving {
            self.restore = now + 1200.;
        }
        let target = if !reveal && now < self.restore {
            1.
        } else {
            0.
        };
        let dt = (now - self.last.replace(now).unwrap_or(now)).max(0.) as f32;
        self.fade = if reduced || reveal {
            target
        } else {
            self.fade + (target - self.fade).clamp(-dt / 180., dt / 180.)
        };
        1. - 0.56 * self.fade
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn order_skip_expire_resume() {
        let mut g = Guidance::new(2);
        assert_eq!(g.lesson(1., 7, false), 1);
        g.dismiss();
        assert_eq!(g.lesson(2., 7, false), 0);
        assert_eq!(g.lesson(800., 7, false), 4);
        assert_eq!(g.lesson(9400., 7, false), 0);
        assert_eq!(g.completed(), 3);
        assert_eq!(Guidance::new(g.completed()).lesson(1., 7, false), 4);
        assert_eq!(g.lesson(10010., 8, true), 0);
        assert_eq!(g.lesson(10100., 8, false), 8);
    }
    #[test]
    fn motion_has_grace_and_focus_wins() {
        let mut g = Guidance::default();
        assert!(g.opacity(10., true, false, true) < 0.5);
        assert!(g.opacity(800., false, false, false) < 0.5);
        assert_eq!(g.opacity(810., false, true, false), 1.);
        assert_eq!(g.opacity(1400., false, false, true), 1.);
    }
}

/// Right-aligned auxiliary panel inside the host's usable viewport, in points.
/// Return left, top, width and height. Text entry stays with the host IME.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn side_panel(width: f32, height: f32, max_width: f32, max_height: f32) -> Vec<f32> {
    let w = width.min(max_width).max(0.);
    let h = height.min(max_height).max(0.);
    vec![width - w, (height - h) / 2., w, h]
}
#[test]
fn strip_and_panel_follow_available_space() {
    let mut g = Guidance::default();
    assert!(!g.reveal_strip(1., false, 80.));
    assert!(g.reveal_strip(10., false, 20.));
    assert!(g.reveal_strip(500., false, 100.));
    assert!(!g.reveal_strip(700., false, 100.));
    assert!(g.reveal_strip(701., true, 100.));
    assert_eq!(side_panel(360., 610., 430., 640.), [0., 0., 360., 610.]);
    assert_eq!(side_panel(1200., 800., 430., 640.), [770., 80., 430., 640.]);
}
