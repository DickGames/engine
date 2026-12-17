//! Shared simulation and command producer, free of window or GPU dependencies.
mod draw;
pub mod flight;
pub mod sea;
#[cfg(target_arch = "wasm32")]
mod wasm;
use flight::Flight;
use mauri_2d::Frame;
use sea::State;

pub const PALETTE: [[u8; 4]; 16] = [
    [9, 26, 42, 255],
    [11, 54, 68, 255],
    [22, 80, 103, 255],
    [72, 196, 200, 255],
    [246, 245, 226, 255],
    [250, 134, 57, 255],
    [217, 65, 70, 255],
    [238, 207, 145, 255],
    [23, 106, 82, 255],
    [152, 211, 103, 255],
    [139, 78, 42, 255],
    [255, 214, 83, 255],
    [4, 14, 23, 255],
    [169, 155, 213, 255],
    [100, 171, 211, 255],
    [60, 84, 105, 255],
];

pub struct Game {
    mode: u32,
    frame: Frame,
    sea: State,
    flight: Flight,
    selected: bool,
    target: Option<u8>,
    tone: u32,
    moves: Vec<u8>,
    flaps: Vec<u32>,
}

impl Game {
    pub fn new(mode: u32) -> Self {
        Self {
            mode: mode.min(1),
            frame: Frame::new(4096),
            sea: State::default(),
            flight: Flight::default(),
            selected: false,
            target: None,
            tone: 0,
            moves: Vec::new(),
            flaps: Vec::new(),
        }
    }
    pub fn mode(&self) -> u32 {
        self.mode
    }
    pub fn sound(&mut self) -> u32 {
        std::mem::take(&mut self.tone)
    }
    /// Hit testing in virtual coordinates, shared by browser and native windows.
    pub fn action_at(&self, x: f32, y: f32) -> Option<u32> {
        if !(0.0..320.).contains(&x) || !(0.0..240.).contains(&y) {
            return None;
        }
        if self.mode == 1 {
            return match (x, y) {
                (_, y) if y < 180. => Some(64),
                (x, y) if y >= 192. && x >= 240. => Some(67),
                (x, y) if y >= 192. && x >= 160. => Some(66),
                _ => None,
            };
        }
        if x >= 240. {
            return Some(if y < 96. {
                64
            } else if y < 144. {
                65
            } else if y < 192. {
                66
            } else {
                67
            });
        }
        if (8.0..232.).contains(&x) && (8.0..232.).contains(&y) {
            return Some(((y - 8.) / 28.) as u32 * 8 + ((x - 8.) / 28.) as u32);
        }
        None
    }
    pub fn input(&mut self, action: u32) -> bool {
        match action {
            66 | 67 => {
                *self = Self::new(if action == 66 {
                    self.mode
                } else {
                    1 - self.mode
                });
            }
            0..=64 if self.mode == 1 => {
                if self.flight.lost {
                    *self = Self::new(1)
                }
                let t = self.flight.tick;
                if self.flaps.last() != Some(&t) {
                    self.flaps.push(t)
                }
                self.flight.flap();
                self.tone = 440;
            }
            0..=63 if self.sea.status == 0 => {
                let cell = action as u8;
                if cell == self.sea.boat {
                    self.selected = true;
                    self.target = None;
                } else if self.selected && self.sea.forecast(cell).is_some() {
                    self.target = Some(cell)
                } else {
                    return false;
                }
                self.tone = 330;
            }
            64 if self.mode == 0 => {
                let Some(target) = self.target.take() else {
                    return false;
                };
                let Some(next) = self.sea.forecast(target) else {
                    return false;
                };
                self.sea = next;
                self.moves.push(target);
                self.selected = false;
                self.tone = 660;
            }
            65 => {
                self.selected = false;
                self.target = None;
            }
            _ => return false,
        }
        true
    }
    pub fn tick(&mut self) {
        if self.mode == 1 {
            self.flight.step()
        }
    }
    pub fn hash(&self) -> u32 {
        if self.mode == 1 {
            self.flight.hash()
        } else {
            self.sea.hash()
        }
    }
    pub fn frame(&mut self) -> &[f32] {
        self.frame.reset();
        draw::draw(self);
        self.frame.data()
    }

    // Persist committed decisions. A preview never mutates the journal.
    pub fn save(&self) -> Vec<u8> {
        let mut bytes = vec![self.mode as u8];
        bytes.extend(self.hash().to_le_bytes());
        if self.mode == 0 {
            bytes.extend(&self.moves)
        } else {
            bytes.extend(self.flight.tick.to_le_bytes());
            for t in &self.flaps {
                bytes.extend(t.to_le_bytes())
            }
        }
        bytes
    }
    pub fn load(&mut self, bytes: &[u8]) -> bool {
        if !(5..=65536).contains(&bytes.len()) || bytes[0] > 1 {
            return false;
        }
        let mut restored = Self::new(bytes[0] as u32);
        if bytes[0] == 0 {
            if bytes.len() > 17 {
                return false;
            }
            for &to in &bytes[5..] {
                let Some(next) = restored.sea.forecast(to) else {
                    return false;
                };
                restored.sea = next;
                restored.moves.push(to);
            }
        } else {
            if bytes.len() < 9 || (bytes.len() - 9) % 4 != 0 {
                return false;
            }
            let tick = u32::from_le_bytes(bytes[5..9].try_into().unwrap());
            if tick > 1_000_000 {
                return false;
            }
            let mut flaps = bytes[9..]
                .chunks_exact(4)
                .map(|w| u32::from_le_bytes(w.try_into().unwrap()))
                .peekable();
            for t in 0..=tick {
                if flaps.peek() == Some(&t) {
                    flaps.next();
                    restored.input(64);
                }
                if t < tick {
                    restored.tick();
                    if restored.flight.tick != t + 1 {
                        return false;
                    }
                }
            }
            if flaps.next().is_some() {
                return false;
            }
        }
        if restored.hash().to_le_bytes() != bytes[1..5] {
            return false;
        }
        restored.tone = 0;
        *self = restored;
        true
    }
}

#[test]
fn saves_are_atomic_and_ignore_uncommitted_intent() {
    for mode in [0, 1] {
        let mut game = Game::new(mode);
        if mode == 0 {
            assert!(game.input(57) && game.input(41) && game.input(64));
            assert!(!game.input(64));
            game.input(42);
        } else {
            game.input(64);
            for _ in 0..20 {
                game.tick()
            }
        }
        let mut save = game.save();
        let mut other = Game::new(1 - mode);
        assert!(other.load(&save));
        assert_eq!(other.hash(), game.hash());
        assert!(!other.selected);
        save[1] ^= 1;
        assert!(!other.load(&save));
        assert_eq!(other.hash(), game.hash());
    }
}

#[test]
fn hit_regions_follow_game_layout() {
    let mut g = Game::new(0);
    assert_eq!(g.action_at(50., 218.), Some(57));
    assert_eq!(g.action_at(240., 144.), Some(66));
    assert_eq!(g.action_at(f32::NAN, 90.), None);
    g.input(67);
    assert_eq!(g.action_at(250., 150.), Some(64));
    assert_eq!(g.action_at(170., 216.), Some(66));
    assert_eq!(g.action_at(240., 216.), Some(67));
    assert_eq!(g.action_at(120., 216.), None);
}
