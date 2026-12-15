//! One-shot interactions with a timed cue. The host supplies monotonic time
//! and owns the lifetime of an attempt (including cancellation).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReactionWindow {
    pub opens_ms: u64,
    pub closes_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Timing {
    Early,
    Hit,
    Late,
}

impl ReactionWindow {
    pub fn new(start_ms: u64, delay_ms: u64, duration_ms: u64) -> Option<Self> {
        if duration_ms == 0 {
            return None;
        }
        let opens_ms = start_ms.checked_add(delay_ms)?;
        Some(Self {
            opens_ms,
            closes_ms: opens_ms.checked_add(duration_ms)?,
        })
    }

    pub fn timing(&self, now_ms: u64) -> Timing {
        if now_ms < self.opens_ms {
            Timing::Early
        } else if now_ms < self.closes_ms {
            Timing::Hit
        } else {
            Timing::Late
        }
    }
}

#[test]
fn cue_includes_open_and_excludes_close() {
    let window = ReactionWindow::new(100, 450, 300).unwrap();
    assert_eq!(window.timing(549), Timing::Early);
    assert_eq!(window.timing(550), Timing::Hit);
    assert_eq!(window.timing(849), Timing::Hit);
    assert_eq!(window.timing(850), Timing::Late);
    assert!(ReactionWindow::new(0, 0, 0).is_none());
    assert!(ReactionWindow::new(u64::MAX, 1, 2).is_none());
}
