//! Deterministic side-scroll flight sim. Exact port of `examples/flight/model.mjs`.

const WIDTH: i32 = 320;
const HEIGHT: i32 = 180;
const PLANE_W: i32 = 16;
const PLANE_H: i32 = 10;
const PLANE_X: i32 = 40;
const OB_W: i32 = 18;
const OB_POOL: usize = 8;
const SPAWN_GAP: i32 = 78;
const SCROLL: i32 = 2;
const SCALE: i32 = 256;
const GRAVITY: i32 = 10;
const FLAP_VY: i32 = -155;
const VY_MAX: i32 = 8 * SCALE;
const GAP_MIN: i32 = 44;
const GAP_SPAN: i32 = 28;
const CEILING: i32 = 4;
const FLOOR: i32 = HEIGHT - 12;
const START_Y: i32 = 80 * SCALE;
const THEME_SUNSET: i32 = 0;

#[derive(Clone, Copy)]
struct Obstacle {
    alive: bool,
    x: i32,
    gap_y: i32,
    gap_h: i32,
    scored: bool,
}

impl Obstacle {
    const fn empty() -> Self {
        Self {
            alive: false,
            x: 0,
            gap_y: 0,
            gap_h: 0,
            scored: false,
        }
    }
}

/// Integer fixed 60 Hz flight model. Public `y` is pixel Y; subpixels stay private.
pub struct Flight {
    pub tick: u32,
    pub score: u32,
    pub lost: bool,
    pub y: i32,
    y_sub: i32,
    vy: i32,
    started: bool,
    rng: u32,
    theme_id: i32,
    spawn_in: i32,
    pool: [Obstacle; OB_POOL],
}

impl Default for Flight {
    fn default() -> Self {
        Self::new(42)
    }
}

impl Flight {
    /// `seed` zero becomes 1 (JS `seed >>> 0 || 1`). Theme is sunset.
    pub fn new(seed: u32) -> Self {
        let mut f = Self {
            tick: 0,
            score: 0,
            lost: false,
            y: px(START_Y),
            y_sub: START_Y,
            vy: 0,
            started: false,
            rng: if seed == 0 { 1 } else { seed },
            theme_id: THEME_SUNSET,
            spawn_in: 30,
            pool: [Obstacle::empty(); OB_POOL],
        };
        f.sync_y();
        f
    }

    pub fn flap(&mut self) {
        if self.lost {
            return;
        }
        self.started = true;
        self.vy = FLAP_VY;
    }

    pub fn step(&mut self) {
        if self.lost || !self.started {
            return;
        }
        self.vy = clamp(self.vy + GRAVITY, -VY_MAX, VY_MAX);
        self.y_sub += self.vy;
        self.sync_y();
        self.spawn_in -= 1;
        if self.spawn_in <= 0 {
            self.spawn();
            self.spawn_in = SPAWN_GAP;
        }
        for o in &mut self.pool {
            if !o.alive {
                continue;
            }
            o.x -= SCROLL;
            if !o.scored && o.x + OB_W < PLANE_X {
                o.scored = true;
                self.score += 1;
            }
            if o.x + OB_W < -4 {
                o.alive = false;
            }
        }
        if self.collide() {
            self.lost = true;
        }
        self.tick += 1;
    }

    pub fn hash(&self) -> u32 {
        let mut alive: Vec<(i32, i32, i32, i32)> = self
            .pool
            .iter()
            .filter(|o| o.alive)
            .map(|o| (o.x, o.gap_y, o.gap_h, if o.scored { 1 } else { 0 }))
            .collect();
        alive.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut words: Vec<i32> = vec![
            self.tick as i32,
            self.score as i32,
            if self.lost { 1 } else { 0 },
            self.theme_id,
            self.rng as i32,
            self.y,
            px(self.vy),
            self.spawn_in,
            alive.len() as i32,
        ];
        for (x, gap_y, gap_h, scored) in alive {
            words.extend([x, gap_y, gap_h, scored]);
        }
        hash_words(&words)
    }

    /// Alive obstacles as `(x, gap_y, gap_h)`, sorted like the JS snapshot.
    pub fn obstacles(&self) -> Vec<(i32, i32, i32)> {
        let mut out: Vec<(i32, i32, i32)> = self
            .pool
            .iter()
            .filter(|o| o.alive)
            .map(|o| (o.x, o.gap_y, o.gap_h))
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        out
    }

    fn sync_y(&mut self) {
        self.y = px(self.y_sub);
    }

    fn rand(&mut self) -> u32 {
        self.rng = self.rng.wrapping_mul(1664525).wrapping_add(1013904223);
        self.rng
    }

    fn acquire(&mut self) -> Option<usize> {
        self.pool.iter().position(|o| !o.alive)
    }

    fn spawn(&mut self) {
        let Some(i) = self.acquire() else {
            return;
        };
        let gap_h = GAP_MIN + (self.rand() % GAP_SPAN as u32) as i32;
        let lo = CEILING + 8;
        let hi = FLOOR - gap_h - 8;
        let span = (hi - lo + 1).max(1) as u32;
        let gap_y = lo + (self.rand() % span) as i32;
        let o = &mut self.pool[i];
        o.alive = true;
        o.x = WIDTH + 8;
        o.gap_y = gap_y;
        o.gap_h = gap_h;
        o.scored = false;
    }

    fn hit_obstacle(&self, o: &Obstacle) -> bool {
        let py = self.y;
        let top_h = o.gap_y;
        let bot_y = o.gap_y + o.gap_h;
        let bot_h = HEIGHT - bot_y;
        (top_h > 0 && overlaps(PLANE_X, py, PLANE_W, PLANE_H, o.x, 0, OB_W, top_h))
            || (bot_h > 0 && overlaps(PLANE_X, py, PLANE_W, PLANE_H, o.x, bot_y, OB_W, bot_h))
    }

    fn collide(&self) -> bool {
        let py = self.y;
        if py < CEILING || py + PLANE_H > FLOOR {
            return true;
        }
        self.pool.iter().any(|o| o.alive && self.hit_obstacle(o))
    }
}

fn clamp(n: i32, lo: i32, hi: i32) -> i32 {
    if n < lo {
        lo
    } else if n > hi {
        hi
    } else {
        n
    }
}

fn px(v: i32) -> i32 {
    v / SCALE
}

fn overlaps(ax: i32, ay: i32, aw: i32, ah: i32, bx: i32, by: i32, bw: i32, bh: i32) -> bool {
    ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by
}

/// FNV-1a over little-endian int32 words (JS `hashWords`).
fn hash_words(words: &[i32]) -> u32 {
    let mut h: u32 = 2166136261;
    for &w in words {
        let mut x = w;
        for _ in 0..4 {
            h = (h ^ (x as u32 & 255)).wrapping_mul(16777619);
            x >>= 8;
        }
    }
    h
}

#[cfg(test)]
fn replay(flap_ticks: &[u32], seed: u32, ticks: u32) -> Flight {
    let mut m = Flight::new(seed);
    for t in 0..ticks {
        if flap_ticks.contains(&t) {
            m.flap();
        }
        m.step();
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_words_stable() {
        assert_eq!(hash_words(&[1, 2, 3]), hash_words(&[1, 2, 3]));
        assert_ne!(hash_words(&[1, 2, 3]), hash_words(&[1, 2, 4]));
    }

    #[test]
    fn default_is_seed_42_sunset_start() {
        let f = Flight::default();
        assert_eq!(f.tick, 0);
        assert_eq!(f.score, 0);
        assert!(!f.lost);
        assert_eq!(f.y, 80);
        assert_eq!(f.theme_id, THEME_SUNSET);
        assert_eq!(f.rng, 42);
        assert!(f.obstacles().is_empty());
    }

    #[test]
    fn identical_flap_journals_match() {
        let flaps = [0, 28, 56, 84, 112, 140, 168];
        let a = replay(&flaps, 42, 200);
        let b = replay(&flaps, 42, 200);
        assert_eq!(a.hash(), b.hash());
        assert_eq!(a.tick, b.tick);
        assert_eq!(a.score, b.score);
        assert_eq!(a.lost, b.lost);
        assert_eq!(a.y, b.y);
        assert_eq!(a.obstacles(), b.obstacles());
    }

    #[test]
    fn different_seeds_diverge() {
        let flaps = [0, 30, 60, 90];
        let a = replay(&flaps, 1, 120);
        let b = replay(&flaps, 2, 120);
        assert_ne!(a.hash(), b.hash());
    }

    #[test]
    fn missing_flap_changes_hash() {
        let full = replay(&[0, 28, 56, 84], 7, 100);
        let miss = replay(&[0, 28, 56], 7, 100);
        assert!(!full.lost);
        assert!(!miss.lost);
        assert_ne!(full.hash(), miss.hash());
    }

    #[test]
    fn collision_freezes() {
        let mut m = Flight::new(3);
        m.flap();
        for _ in 0..400 {
            m.step();
        }
        assert!(m.lost);
        assert!(m.tick >= 1);
        let score = m.score;
        let h = m.hash();
        let tick = m.tick;
        for _ in 0..30 {
            m.step();
        }
        assert_eq!(m.score, score);
        assert!(m.lost);
        assert_eq!(m.hash(), h);
        assert_eq!(m.tick, tick);
    }

    #[test]
    fn waits_for_first_flap_idle_over_one_second() {
        let mut waiting = Flight::new(9);
        for _ in 0..120 {
            waiting.step();
        }
        assert_eq!(waiting.tick, 0);
        assert!(!waiting.lost);
        assert_eq!(waiting.y, 80);

        let mut idle = Flight::new(9);
        idle.flap();
        let mut frames = 0u32;
        while !idle.lost && frames < 600 {
            idle.step();
            frames += 1;
        }
        assert!(idle.lost);
        assert!(
            frames > 60,
            "expected >60 frames before crash, got {frames}"
        );
    }

    #[test]
    fn flap_raises_versus_idle() {
        let mut idle = Flight::new(9);
        let mut flown = Flight::new(9);
        idle.flap();
        flown.flap();
        for i in 0..40 {
            if i > 0 && i % 30 == 0 {
                flown.flap();
            }
            idle.step();
            flown.step();
        }
        assert!(flown.y < idle.y);
    }

    #[test]
    fn obstacles_pooled_cap_eight() {
        let mut m = Flight::new(11);
        let mut peak = 0usize;
        let mut last_flap: i32 = -999;
        for t in 0..500 {
            if m.lost {
                break;
            }
            let mid = m.y + PLANE_H / 2;
            let next = m
                .obstacles()
                .into_iter()
                .find(|(x, _, _)| x + OB_W >= PLANE_X);
            let target = next.map(|(_, gy, gh)| gy + gh / 2).unwrap_or(88);
            if (m.tick == 0 || mid > target + 5 || (px(m.vy) > 0 && mid > target - 3))
                && t - last_flap >= 28
            {
                m.flap();
                last_flap = t;
            }
            m.step();
            let n = m.obstacles().len();
            peak = peak.max(n);
            assert!(n <= 8);
        }
        assert!(peak >= 2);
    }

    #[test]
    fn deterministic_pilot_replay_matches() {
        let seed = 42;
        let mut flaps = Vec::new();
        let mut live = Flight::new(seed);
        let mut last_flap: i32 = -999;
        for t in 0..600 {
            if live.lost {
                break;
            }
            let mid = live.y + PLANE_H / 2;
            let next = live
                .obstacles()
                .into_iter()
                .find(|(x, _, _)| x + OB_W >= PLANE_X);
            let target = next.map(|(_, gy, gh)| gy + gh / 2).unwrap_or(88);
            let want = live.tick == 0 || mid > target + 5 || (px(live.vy) > 0 && mid > target - 3);
            if want && t - last_flap >= 28 {
                live.flap();
                flaps.push(t as u32);
                last_flap = t;
            }
            live.step();
            if live.score >= 1 && live.tick > 160 {
                break;
            }
        }
        assert!(!live.lost);
        assert!(live.score >= 1, "expected score >= 1, got {}", live.score);
        assert!(flaps.len() >= 2);

        let journaled = replay(&flaps, seed, live.tick);
        assert_eq!(journaled.hash(), live.hash());
        assert_eq!(journaled.tick, live.tick);
        assert_eq!(journaled.score, live.score);
        assert_eq!(journaled.lost, live.lost);
        assert_eq!(journaled.y, live.y);
        assert_eq!(journaled.obstacles(), live.obstacles());
    }
}
