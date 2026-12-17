//! Beacon-run: keyboard grid collect-a-thon (288×240), rust2d wasm ABI.
//!
//! Winning replay (actions `0=Left 1=Right 2=Up 3=Down`):
//! Right x8, left x3, down x2, left x3, down x2, left x2, down x2, right x3.
//! Beacons at (9,1), (1,5), (4,7). Hazards at (5,4) and (7,6).

use mauri_2d::Frame;

pub const PALETTE: [[u8; 4]; 16] = [
    [18, 12, 28, 255],
    [45, 38, 68, 255],
    [62, 52, 88, 255],
    [240, 186, 78, 255],
    [255, 214, 120, 255],
    [120, 210, 92, 255],
    [200, 68, 72, 255],
    [28, 22, 40, 255],
    [180, 130, 255, 255],
    [90, 200, 190, 255],
    [255, 140, 50, 255],
    [150, 150, 160, 255],
    [8, 6, 14, 255],
    [110, 90, 140, 255],
    [220, 235, 210, 255],
    [70, 60, 95, 255],
];

const VW: f32 = 288.;
const VH: f32 = 240.;
const GW: u8 = 12;
const GH: u8 = 9;
const CELL: f32 = 16.;
const OX: f32 = 48.;
const OY: f32 = 36.;

const C_BG: usize = 12;
const C_WALL: usize = 1;
const C_FLOOR: usize = 2;
const C_PLAYER: usize = 3;
const C_BEACON: usize = 4;
const C_BEACON_OFF: usize = 8;
const C_HAZARD: usize = 6;
const C_WIN: usize = 5;

/// Documented win sequence for native replay tests.
pub const WIN_ACTIONS: &[u32] = &[
    1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 3, 3, 0, 0, 0, 3, 3, 0, 0, 3, 3, 1, 1, 1,
];

const LEVEL: [&str; 9] = [
    "############",
    "#@.......1.#",
    "#.####.#.#.#",
    "#........#.#",
    "###.#!##.#.#",
    "#2......#..#",
    "#.#.##.!#..#",
    "#...3......#",
    "############",
];

#[derive(Clone, Copy, PartialEq, Eq)]
struct Parsed {
    start: (u8, u8),
    beacons: [(u8, u8); 3],
    walls: [bool; (GW as usize) * (GH as usize)],
    hazards: [(u8, u8); 2],
    hazard_len: u8,
}

fn parse_level() -> Parsed {
    let mut start = (1u8, 1u8);
    let mut beacons = [(0u8, 0u8); 3];
    let mut walls = [false; (GW as usize) * (GH as usize)];
    let mut hazards = [(0u8, 0u8); 2];
    let mut hazard_len = 0u8;
    for (y, row) in LEVEL.iter().enumerate() {
        for (x, ch) in row.bytes().enumerate() {
            if x >= GW as usize {
                break;
            }
            let p = (x, y);
            match ch {
                b'#' => walls[idx(p.0 as u8, p.1 as u8)] = true,
                b'@' => start = (p.0 as u8, p.1 as u8),
                b'1' => beacons[0] = (p.0 as u8, p.1 as u8),
                b'2' => beacons[1] = (p.0 as u8, p.1 as u8),
                b'3' => beacons[2] = (p.0 as u8, p.1 as u8),
                b'!' => {
                    if (hazard_len as usize) < hazards.len() {
                        hazards[hazard_len as usize] = (p.0 as u8, p.1 as u8);
                        hazard_len += 1;
                    }
                }
                _ => {}
            }
        }
    }
    for y in 0..GH {
        for x in 0..GW {
            if y == 0 || y == GH - 1 || x == 0 || x == GW - 1 {
                walls[idx(x, y)] = true;
            }
        }
    }
    Parsed {
        start,
        beacons,
        walls,
        hazards,
        hazard_len,
    }
}

fn idx(x: u8, y: u8) -> usize {
    y as usize * GW as usize + x as usize
}

fn beacon_index(beacons: &[(u8, u8); 3], x: u8, y: u8) -> Option<u8> {
    for (i, &(bx, by)) in beacons.iter().enumerate() {
        if bx == x && by == y {
            return Some(i as u8);
        }
    }
    None
}

fn is_hazard(parsed: &Parsed, x: u8, y: u8) -> bool {
    for i in 0..parsed.hazard_len as usize {
        if parsed.hazards[i] == (x, y) {
            return true;
        }
    }
    false
}

pub struct Game {
    parsed: Parsed,
    px: u8,
    py: u8,
    collected: u8,
    won: bool,
    tone: u32,
    frame: Frame,
}

impl Game {
    pub fn new(_mode: u32) -> Self {
        let parsed = parse_level();
        let (sx, sy) = parsed.start;
        Self {
            parsed,
            px: sx,
            py: sy,
            collected: 0,
            won: false,
            tone: 0,
            frame: Frame::new(512),
        }
    }

    pub fn mode(&self) -> u32 {
        0
    }

    pub fn sound(&mut self) -> u32 {
        std::mem::take(&mut self.tone)
    }

    pub fn action_at(&self, x: f32, y: f32) -> Option<u32> {
        if !(0.0..VW).contains(&x) || !(0.0..VH).contains(&y) {
            return None;
        }
        if x >= 252. && y < 28. {
            return Some(66);
        }
        const PAD_Y: f32 = 192.;
        if y >= PAD_Y {
            if x < 88. {
                return Some(0);
            }
            if x >= 200. {
                return Some(1);
            }
            if (120.0..168.0).contains(&x) {
                if y >= PAD_Y + 20. {
                    return Some(3);
                }
                return Some(2);
            }
        }
        None
    }

    fn walkable(&self, x: u8, y: u8) -> bool {
        if x >= GW || y >= GH {
            return false;
        }
        !self.parsed.walls[idx(x, y)]
    }

    pub fn input(&mut self, action: u32) -> bool {
        if action == 66 {
            *self = Self::new(0);
            self.tone = 330;
            return true;
        }
        if self.won || action > 3 {
            return false;
        }
        let (dx, dy) = match action {
            0 => (-1i32, 0),
            1 => (1, 0),
            2 => (0, -1),
            3 => (0, 1),
            _ => return false,
        };
        let nx = self.px as i32 + dx;
        let ny = self.py as i32 + dy;
        if nx < 0 || ny < 0 || nx >= GW as i32 || ny >= GH as i32 {
            return false;
        }
        let (nx, ny) = (nx as u8, ny as u8);
        if !self.walkable(nx, ny) {
            return false;
        }
        self.px = nx;
        self.py = ny;
        if is_hazard(&self.parsed, nx, ny) {
            let (sx, sy) = self.parsed.start;
            self.px = sx;
            self.py = sy;
            self.tone = 180;
            return true;
        }
        if let Some(b) = beacon_index(&self.parsed.beacons, nx, ny) {
            let bit = 1u8 << b;
            if self.collected & bit == 0 {
                self.collected |= bit;
                self.tone = 660;
            }
        }
        if self.collected == 0b111 {
            self.won = true;
            self.tone = 880;
        } else {
            self.tone = 440;
        }
        true
    }

    pub fn tick(&mut self) {}

    pub fn hash(&self) -> u32 {
        let mut h = self.px as u32;
        h = h.wrapping_mul(31).wrapping_add(self.py as u32);
        h = h.wrapping_mul(31).wrapping_add(self.collected as u32);
        h = h.wrapping_mul(31).wrapping_add(u32::from(self.won));
        h
    }

    pub fn frame(&mut self) -> &[f32] {
        self.frame.reset();
        draw(self);
        self.frame.data()
    }

    pub fn save(&self) -> Vec<u8> {
        let mut bytes = vec![0u8];
        bytes.extend(self.hash().to_le_bytes());
        bytes.push(self.px);
        bytes.push(self.py);
        bytes.push(self.collected);
        bytes.push(u8::from(self.won));
        bytes.push(0);
        bytes
    }

    pub fn load(&mut self, bytes: &[u8]) -> bool {
        if bytes.len() != 10 || bytes[0] != 0 || bytes[9] != 0 {
            return false;
        }
        let mut g = Self::new(0);
        g.px = bytes[5];
        g.py = bytes[6];
        g.collected = bytes[7];
        g.won = bytes[8] != 0;
        if !g.walkable(g.px, g.py)
            || g.collected > 0b111
            || bytes[8] > 1
            || g.won != (g.collected == 7)
        {
            return false;
        }
        if g.hash().to_le_bytes() != bytes[1..5] {
            return false;
        }
        g.tone = 0;
        *self = g;
        true
    }
}

const UW: f32 = 1. / 16.;

fn uv(i: usize) -> f32 {
    (i & 15) as f32 * UW
}

fn rect(frame: &mut Frame, x: f32, y: f32, w: f32, h: f32, color: usize, opacity: f32) {
    frame
        .sprite(x, y, w, h, uv(color), 0., UW, 1., opacity.clamp(0., 1.))
        .expect("frame capacity");
}

fn draw(game: &mut Game) {
    rect(&mut game.frame, 0., 0., VW, VH, C_BG, 1.);
    for y in 0..GH {
        for x in 0..GW {
            let sx = OX + f32::from(x) * CELL;
            let sy = OY + f32::from(y) * CELL;
            if game.parsed.walls[idx(x, y)] {
                rect(&mut game.frame, sx, sy, CELL, CELL, C_WALL, 1.);
            } else {
                rect(&mut game.frame, sx, sy, CELL, CELL, C_FLOOR, 1.);
            }
            if is_hazard(&game.parsed, x, y) {
                rect(
                    &mut game.frame,
                    sx + 2.,
                    sy + 2.,
                    CELL - 4.,
                    CELL - 4.,
                    C_HAZARD,
                    1.,
                );
            }
        }
    }
    for (i, &(bx, by)) in game.parsed.beacons.iter().enumerate() {
        let bit = 1u8 << i;
        let got = game.collected & bit != 0;
        let sx = OX + f32::from(bx) * CELL;
        let sy = OY + f32::from(by) * CELL;
        rect(
            &mut game.frame,
            sx + 3.,
            sy + 3.,
            CELL - 6.,
            CELL - 6.,
            if got { C_BEACON_OFF } else { C_BEACON },
            if got { 0.45 } else { 1. },
        );
    }
    let sx = OX + f32::from(game.px) * CELL;
    let sy = OY + f32::from(game.py) * CELL;
    rect(
        &mut game.frame,
        sx + 2.,
        sy + 2.,
        CELL - 4.,
        CELL - 4.,
        if game.won { C_WIN } else { C_PLAYER },
        1.,
    );
    let pad_y = 192.;
    rect(&mut game.frame, 40., pad_y, 48., 20., C_WALL, 0.9);
    rect(&mut game.frame, 200., pad_y, 48., 20., C_WALL, 0.9);
    rect(&mut game.frame, 120., pad_y, 48., 20., C_WALL, 0.9);
    rect(&mut game.frame, 120., pad_y + 20., 48., 20., C_WALL, 0.9);
}

#[test]
fn replay_win_sequence() {
    let mut g = Game::new(0);
    for &a in WIN_ACTIONS {
        assert!(g.input(a), "action {}", a);
    }
    assert!(g.won);
    assert_eq!(g.collected, 0b111);
}

#[test]
fn hazard_respawns_at_start() {
    let mut g = Game::new(0);
    let (sx, sy) = g.parsed.start;
    for _ in 0..2 {
        g.input(3);
    }
    for _ in 0..4 {
        g.input(1);
    }
    assert!(g.input(3));
    assert!(!g.won);
    assert_eq!(g.px, sx);
    assert_eq!(g.py, sy);
}

#[test]
fn save_roundtrip_matches_hash() {
    let mut g = Game::new(0);
    for &a in WIN_ACTIONS {
        g.input(a);
    }
    let save = g.save();
    let mut other = Game::new(0);
    assert!(other.load(&save));
    assert_eq!(other.hash(), g.hash());
    assert!(other.won);
    let mut bad = save.clone();
    bad[2] ^= 4;
    assert!(!other.load(&bad));
}

#[test]
fn action_at_maps_dpad_and_restart() {
    let g = Game::new(0);
    assert_eq!(g.action_at(50., 200.), Some(0));
    assert_eq!(g.action_at(230., 200.), Some(1));
    assert_eq!(g.action_at(120., 200.), Some(2));
    assert_eq!(g.action_at(130., 212.), Some(3));
    assert_eq!(g.action_at(260., 12.), Some(66));
    assert_eq!(g.action_at(1000., 10.), None);
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::{Game, PALETTE};
    use std::cell::{Cell, RefCell};

    const LOAD_CAP: usize = 65536;

    thread_local! {
        static GAME: RefCell<Option<Game>> = const { RefCell::new(None) };
        static SPRITES: Cell<u32> = const { Cell::new(0) };
        static SAVE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        static LOAD: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[no_mangle]
    pub extern "C" fn init(mode: u32) {
        GAME.with(|g| *g.borrow_mut() = Some(Game::new(mode)));
        SPRITES.set(0);
    }

    #[no_mangle]
    pub extern "C" fn input(action: u32) -> u32 {
        GAME.with(|g| {
            g.borrow_mut()
                .as_mut()
                .map(|game| u32::from(game.input(action)))
                .unwrap_or(0)
        })
    }

    #[no_mangle]
    pub extern "C" fn tick() {
        GAME.with(|g| {
            if let Some(game) = g.borrow_mut().as_mut() {
                game.tick();
            }
        });
    }

    #[no_mangle]
    pub extern "C" fn render() -> *const f32 {
        GAME.with(|g| {
            let mut slot = g.borrow_mut();
            let Some(game) = slot.as_mut() else {
                SPRITES.set(0);
                return std::ptr::null();
            };
            let data = game.frame();
            SPRITES.set((data.len() / 9) as u32);
            data.as_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn count() -> u32 {
        SPRITES.get()
    }

    #[no_mangle]
    pub extern "C" fn palette() -> *const u8 {
        PALETTE.as_ptr().cast()
    }

    #[no_mangle]
    pub extern "C" fn hash() -> u32 {
        GAME.with(|g| g.borrow().as_ref().map(Game::hash).unwrap_or(0))
    }

    #[no_mangle]
    pub extern "C" fn mode() -> u32 {
        GAME.with(|g| g.borrow().as_ref().map(Game::mode).unwrap_or(0))
    }

    #[no_mangle]
    pub extern "C" fn sound() -> u32 {
        GAME.with(|g| g.borrow_mut().as_mut().map(Game::sound).unwrap_or(0))
    }

    #[no_mangle]
    pub extern "C" fn save() -> *const u8 {
        let bytes = GAME.with(|g| g.borrow().as_ref().map(Game::save).unwrap_or_default());
        SAVE.with(|s| {
            let mut buf = s.borrow_mut();
            *buf = bytes;
            buf.as_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn save_len() -> u32 {
        SAVE.with(|s| s.borrow().len() as u32)
    }

    #[no_mangle]
    pub extern "C" fn load_ptr() -> *mut u8 {
        LOAD.with(|l| {
            let mut buf = l.borrow_mut();
            if buf.len() < LOAD_CAP {
                buf.resize(LOAD_CAP, 0);
            }
            buf.as_mut_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn load(len: u32) -> u32 {
        GAME.with(|g| {
            LOAD.with(|l| {
                let buf = l.borrow();
                let n = len as usize;
                if n > buf.len() {
                    return 0;
                }
                g.borrow_mut()
                    .as_mut()
                    .map(|game| u32::from(game.load(&buf[..n])))
                    .unwrap_or(0)
            })
        })
    }

    #[no_mangle]
    pub extern "C" fn action_at(x: f32, y: f32) -> i32 {
        GAME.with(|g| {
            g.borrow()
                .as_ref()
                .and_then(|game| game.action_at(x, y))
                .map_or(-1, |v| v as i32)
        })
    }
}
