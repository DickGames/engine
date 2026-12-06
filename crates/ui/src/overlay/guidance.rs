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
