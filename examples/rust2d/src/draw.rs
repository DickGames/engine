//! Packed sprite frame preparation for the shared island demo (320×240).

use super::sea::{State, REEFS};
use mauri_2d::Frame;

const ABSENT: u8 = 255;
const W: usize = 8;
const BOARD: f32 = 224.;
const ORIGIN: f32 = 8.;
const CELL: f32 = 28.;
const UW: f32 = 1. / 16.;

const C_NAVY: usize = 0;
const C_TEAL: usize = 1;
const C_SEA: usize = 2;
const C_CYAN: usize = 3;
const C_FOAM: usize = 4;
const C_ORANGE: usize = 5;
const C_RED: usize = 6;
const C_SAND: usize = 7;
const C_FOREST: usize = 8;
const C_LIME: usize = 9;
const C_BROWN: usize = 10;
const C_YELLOW: usize = 11;
const C_BLACK: usize = 12;
const C_LAVENDER: usize = 13;
const C_SKY: usize = 14;
const C_SLATE: usize = 15;

/// Emit the current game view into `game.frame`.
pub fn draw(game: &mut super::Game) {
    game.frame.reset();
    if game.mode == 0 {
        sea_page(game);
    } else {
        flight_page(game);
    }
}

fn uv(i: usize) -> f32 {
    (i & 15) as f32 * UW
}

fn rect(frame: &mut Frame, x: f32, y: f32, w: f32, h: f32, color: usize, opacity: f32) {
    if w <= 0. || h <= 0. || opacity <= 0. {
        return;
    }
    frame
        .sprite(x, y, w, h, uv(color), 0., UW, 1., opacity.clamp(0., 1.))
        .expect("demo sprite capacity");
}

fn flooded(state: &State, index: usize) -> bool {
    let n = (state.turn / 2) as usize;
    n > 0 && (index / W) >= W - n
}

fn flood_n(turn: u8) -> usize {
    (turn / 2) as usize
}

fn next_flood_n(turn: u8) -> usize {
    ((turn as usize) + 1) / 2
}

fn current_row(state: &State) -> usize {
    (5 + 3 * state.turn as usize) % W
}

fn is_reef(i: usize) -> bool {
    REEFS.iter().any(|&r| r as usize == i)
}

fn cell_xy(i: usize) -> (f32, f32) {
    let x = ORIGIN + (i % W) as f32 * CELL;
    let y = ORIGIN + (i / W) as f32 * CELL;
    (x, y)
}

fn rescued(state: &State) -> u32 {
    state.people.iter().filter(|&&p| p == ABSENT).count() as u32
}

fn sea_page(game: &mut super::Game) {
    let selected = game.selected;
    let target = game.target;
    let state = game.sea.clone();
    let targets = if selected && state.status == 0 {
        state.reachable()
    } else {
        Vec::new()
    };
    let preview = target.and_then(|t| state.forecast(t));
    let can_confirm = target.is_some();
    let frame = &mut game.frame;

    rect(frame, 0., 0., 320., 240., C_NAVY, 1.);
    rect(
        frame,
        ORIGIN - 1.,
        ORIGIN - 1.,
        BOARD + 2.,
        BOARD + 2.,
        C_SLATE,
        1.,
    );

    let flood = flood_n(state.turn);
    let next_n = next_flood_n(state.turn);
    let row = current_row(&state);

    for i in 0..64 {
        let (x, y) = cell_xy(i);
        if is_reef(i) {
            rect(frame, x, y, CELL, CELL, C_SEA, 1.);
            rect(frame, x + 4., y + 10., CELL - 8., CELL - 14., C_SAND, 1.);
            rect(frame, x + 10., y + 6., 6., 10., C_BROWN, 1.);
            rect(frame, x + 8., y + 4., 10., 5., C_FOREST, 1.);
        } else {
            let water = if (i + i / W) % 2 == 0 { C_TEAL } else { C_SEA };
            rect(frame, x, y, CELL, CELL, water, 1.);
            if !flooded(&state, i) {
                rect(frame, x + 2., y + 4., 6., 2., C_CYAN, 0.35);
            }
        }
        if flooded(&state, i) {
            rect(frame, x, y, CELL, CELL, C_NAVY, 0.55);
            rect(frame, x, y + CELL - 4., CELL, 4., C_CYAN, 0.4);
        }
    }

    if next_n > flood && state.status == 0 {
        for r in (W - next_n)..(W - flood) {
            let y0 = ORIGIN + r as f32 * CELL;
            let mut x = ORIGIN;
            while x < ORIGIN + BOARD {
                rect(frame, x, y0 + 2., 3., CELL - 4., C_SKY, 0.28);
                x += 6.;
            }
        }
    }

    for col in 0..W {
        let x = ORIGIN + col as f32 * CELL + CELL - 10.;
        let y = ORIGIN + row as f32 * CELL + CELL * 0.5 - 3.;
        rect(frame, x, y, 6., 6., C_YELLOW, 0.7);
        rect(frame, x + 2., y + 1., 5., 4., C_ORANGE, 0.85);
    }

    for &c in &state.crates {
        if c == ABSENT {
            continue;
        }
        let (x, y) = cell_xy(c as usize);
        rect(frame, x + 6., y + 8., CELL - 12., CELL - 14., C_BROWN, 1.);
        rect(frame, x + 8., y + 10., CELL - 16., 3., C_SAND, 0.8);
        rect(frame, x + 8., y + 18., CELL - 16., 3., C_SAND, 0.55);
    }
    for &p in &state.people {
        if p == ABSENT {
            continue;
        }
        let (x, y) = cell_xy(p as usize);
        rect(frame, x + 8., y + 10., CELL - 16., CELL - 16., C_ORANGE, 1.);
        rect(frame, x + 11., y + 8., 6., 5., C_FOAM, 1.);
        rect(frame, x + 7., y + 16., CELL - 14., 4., C_FOAM, 0.9);
    }
    if state.boat != ABSENT {
        let (x, y) = cell_xy(state.boat as usize);
        draw_boat(frame, x + 4., y + 8., CELL - 8., CELL - 14., 1.);
    }

    if selected && state.status == 0 {
        for t in targets {
            let (x, y) = cell_xy(t as usize);
            rect(
                frame,
                x + CELL * 0.5 - 3.,
                y + CELL * 0.5 - 3.,
                6.,
                6.,
                C_LIME,
                0.85,
            );
            rect(
                frame,
                x + CELL * 0.5 - 1.,
                y + CELL * 0.5 - 1.,
                2.,
                2.,
                C_FOAM,
                1.,
            );
        }
        if state.boat != ABSENT {
            let (x, y) = cell_xy(state.boat as usize);
            border(
                frame,
                x + 1.,
                y + 1.,
                CELL - 2.,
                CELL - 2.,
                2.,
                C_YELLOW,
                1.,
            );
        }
    }

    if let Some(t) = target {
        let (x, y) = cell_xy(t as usize);
        border(frame, x + 2., y + 2., CELL - 4., CELL - 4., 2., C_LIME, 1.);
        rect(frame, x + 4., y + 4., CELL - 8., CELL - 8., C_LIME, 0.2);
        if let Some(next) = preview {
            if next.boat != ABSENT && next.boat != t {
                let (gx, gy) = cell_xy(next.boat as usize);
                draw_boat(frame, gx + 4., gy + 8., CELL - 8., CELL - 14., 0.38);
                border(
                    frame,
                    gx + 2.,
                    gy + 2.,
                    CELL - 4.,
                    CELL - 4.,
                    1.,
                    C_SKY,
                    0.7,
                );
            }
            if next.status == 2 {
                rect(frame, x + 3., y + 3., CELL - 6., CELL - 6., C_RED, 0.25);
            } else if next.status == 1 {
                rect(frame, x + 3., y + 3., CELL - 6., CELL - 6., C_YELLOW, 0.22);
            }
        }
    }

    if state.status == 1 {
        rect(frame, ORIGIN, ORIGIN, BOARD, BOARD, C_YELLOW, 0.12);
    } else if state.status == 2 {
        rect(frame, ORIGIN, ORIGIN, BOARD, BOARD, C_RED, 0.16);
    }

    let r = rescued(&state);
    let turn = (state.turn as u32 + 1).min(12);
    text(
        frame,
        10.,
        1.,
        &format!("RESCUE {r}/3  TURN {turn:02}"),
        C_FOAM,
        1.,
    );
    match state.status {
        1 => text(frame, 70., 116., "WON", C_YELLOW, 1.),
        2 => text(frame, 64., 116., "LOST", C_RED, 1.),
        _ => {}
    }

    sea_buttons(frame, can_confirm, selected);
}

fn sea_buttons(frame: &mut Frame, can_confirm: bool, selected: bool) {
    // confirm y<96, cancel 96..143, restart 144..191, switch >=192
    button(frame, 240., 0., 80., 96., C_FOREST, can_confirm, "CONFIRM");
    button(frame, 240., 96., 80., 48., C_SLATE, selected, "CANCEL");
    button(frame, 240., 144., 80., 48., C_BROWN, true, "RESTART");
    button(frame, 240., 192., 80., 48., C_TEAL, true, "SWITCH");
}

fn button(frame: &mut Frame, x: f32, y: f32, w: f32, h: f32, fill: usize, lit: bool, label: &str) {
    let bg = if lit { fill } else { C_NAVY };
    let op = if lit { 1. } else { 0.55 };
    rect(frame, x, y, w, h, bg, op);
    border(
        frame,
        x + 1.,
        y + 1.,
        w - 2.,
        h - 2.,
        1.,
        if lit { C_FOAM } else { C_SLATE },
        0.9,
    );
    let tw = label.len() as f32 * 4.;
    let tx = x + (w - tw) * 0.5;
    let ty = y + (h - 5.) * 0.5;
    text(
        frame,
        tx,
        ty,
        label,
        if lit { C_YELLOW } else { C_FOAM },
        1.,
    );
}

fn draw_boat(frame: &mut Frame, x: f32, y: f32, w: f32, h: f32, opacity: f32) {
    rect(frame, x, y + h * 0.35, w, h * 0.55, C_SAND, opacity);
    rect(
        frame,
        x + 2.,
        y + h * 0.25,
        w - 4.,
        h * 0.3,
        C_FOAM,
        opacity,
    );
    rect(frame, x + w * 0.35, y, w * 0.4, h * 0.4, C_FOAM, opacity);
    rect(
        frame,
        x + w * 0.45,
        y + 2.,
        w * 0.2,
        h * 0.2,
        C_CYAN,
        opacity,
    );
    rect(frame, x + 3., y + h * 0.45, w - 6., 3., C_ORANGE, opacity);
}

fn border(frame: &mut Frame, x: f32, y: f32, w: f32, h: f32, t: f32, color: usize, opacity: f32) {
    rect(frame, x, y, w, t, color, opacity);
    rect(frame, x, y + h - t, w, t, color, opacity);
    rect(frame, x, y, t, h, color, opacity);
    rect(frame, x + w - t, y, t, h, color, opacity);
}

fn flight_page(game: &mut super::Game) {
    let py = game.flight.y as f32;
    let score = game.flight.score;
    let lost = game.flight.lost;
    let tick = game.flight.tick;
    let obstacles = game.flight.obstacles();
    let frame = &mut game.frame;
    const FH: f32 = 180.;
    const FW: f32 = 320.;

    rect(frame, 0., 0., FW, 240., C_NAVY, 1.);
    rect(frame, 0., 0., FW, FH, C_SKY, 1.);
    rect(frame, 0., 0., FW, 50., C_LAVENDER, 0.35);
    rect(frame, 250., 18., 18., 18., C_YELLOW, 0.95);
    rect(frame, 254., 22., 10., 10., C_ORANGE, 0.9);

    rect(frame, 0., 130., 90., 38., C_SLATE, 0.55);
    rect(frame, 70., 138., 100., 30., C_SLATE, 0.45);
    rect(frame, 180., 132., 120., 36., C_SLATE, 0.5);

    let floor_y = FH - 12.;
    for &(ox, gap_y, gap_h) in &obstacles {
        let x = ox as f32;
        let top_h = gap_y as f32;
        let bot_y = (gap_y + gap_h) as f32;
        if top_h > 0. {
            pipe(frame, x, 0., top_h);
        }
        if bot_y < floor_y {
            pipe(frame, x, bot_y, floor_y - bot_y);
        }
    }

    rect(frame, 0., floor_y, FW, 12., C_BROWN, 1.);
    rect(frame, 0., floor_y, FW, 2., C_SAND, 0.8);
    let mut gx = 0f32;
    while gx < FW {
        rect(frame, gx, floor_y + 4., 2., 4., C_SAND, 0.5);
        gx += 8.;
    }

    draw_plane(frame, 40., py, 16., 10.);

    rect(frame, 0., FH, FW, 60., C_NAVY, 1.);
    text(frame, 8., 6., &format!("SCORE {score}"), C_FOAM, 1.);

    if lost {
        rect(frame, 40., 70., 240., 40., C_BLACK, 0.55);
        text(frame, 72., 78., "CRASHED", C_ORANGE, 1.);
        text(frame, 48., 92., "TAP TO RETRY", C_YELLOW, 1.);
    } else if tick == 0 {
        text(frame, 88., 152., "TAP TO FLAP", C_FOAM, 1.);
    }

    button(frame, 240., 192., 80., 48., C_TEAL, true, "SWITCH");
    button(frame, 160., 192., 80., 48., C_BROWN, true, "RESTART");
}

fn pipe(frame: &mut Frame, x: f32, y: f32, h: f32) {
    if h <= 0. {
        return;
    }
    rect(frame, x, y, 18., h, C_FOREST, 1.);
    rect(frame, x, y, 3., h, C_SLATE, 0.85);
    rect(frame, x + 15., y, 3., h, C_SLATE, 0.85);
    let mut yy = y + 2.;
    while yy + 1. < y + h {
        rect(frame, x + 5., yy, 8., 1., C_LIME, 0.35);
        yy += 6.;
    }
}

fn draw_plane(frame: &mut Frame, x: f32, y: f32, w: f32, h: f32) {
    rect(frame, x + 1., y + 4., 3., 4., C_ORANGE, 1.);
    rect(frame, x + 4., y + 4., 9., 4., C_FOAM, 1.);
    rect(frame, x + 13., y + 5., 2., 2., C_ORANGE, 1.);
    rect(frame, x + 8., y + 3., 4., 2., C_BLACK, 1.);
    rect(frame, x + 9., y + 3., 3., 2., C_CYAN, 1.);
    rect(frame, x + 6., y + 8., 5., 2., C_ORANGE, 1.);
    rect(frame, x + 5., y + 2., 2., 2., C_ORANGE, 1.);
    let _ = (w, h);
}

fn text(frame: &mut Frame, mut x: f32, y: f32, s: &str, color: usize, opacity: f32) {
    for ch in s.chars() {
        draw_glyph(frame, x, y, ch, color, opacity);
        x += 4.;
    }
}

fn draw_glyph(frame: &mut Frame, x: f32, y: f32, ch: char, color: usize, opacity: f32) {
    let rows = glyph(ch);
    for (ry, row) in rows.iter().enumerate() {
        for sx in 0..3 {
            if row & (1 << (2 - sx)) != 0 {
                rect(frame, x + sx as f32, y + ry as f32, 1., 1., color, opacity);
            }
        }
    }
}

/// Tiny 3×5 bitmap glyphs (columns packed in low 3 bits per row).
fn glyph(ch: char) -> [u8; 5] {
    match ch.to_ascii_uppercase() {
        '0' => [0b111, 0b101, 0b101, 0b101, 0b111],
        '1' => [0b010, 0b110, 0b010, 0b010, 0b111],
        '2' => [0b111, 0b001, 0b111, 0b100, 0b111],
        '3' => [0b111, 0b001, 0b111, 0b001, 0b111],
        '4' => [0b101, 0b101, 0b111, 0b001, 0b001],
        '5' => [0b111, 0b100, 0b111, 0b001, 0b111],
        '6' => [0b111, 0b100, 0b111, 0b101, 0b111],
        '7' => [0b111, 0b001, 0b010, 0b010, 0b010],
        '8' => [0b111, 0b101, 0b111, 0b101, 0b111],
        '9' => [0b111, 0b101, 0b111, 0b001, 0b111],
        'A' => [0b010, 0b101, 0b111, 0b101, 0b101],
        'B' => [0b110, 0b101, 0b110, 0b101, 0b110],
        'C' => [0b011, 0b100, 0b100, 0b100, 0b011],
        'D' => [0b110, 0b101, 0b101, 0b101, 0b110],
        'E' => [0b111, 0b100, 0b110, 0b100, 0b111],
        'F' => [0b111, 0b100, 0b110, 0b100, 0b100],
        'G' => [0b011, 0b100, 0b101, 0b101, 0b011],
        'H' => [0b101, 0b101, 0b111, 0b101, 0b101],
        'I' => [0b111, 0b010, 0b010, 0b010, 0b111],
        'K' => [0b101, 0b101, 0b110, 0b101, 0b101],
        'L' => [0b100, 0b100, 0b100, 0b100, 0b111],
        'M' => [0b101, 0b111, 0b111, 0b101, 0b101],
        'N' => [0b101, 0b111, 0b111, 0b101, 0b101],
        'O' => [0b010, 0b101, 0b101, 0b101, 0b010],
        'P' => [0b110, 0b101, 0b110, 0b100, 0b100],
        'R' => [0b110, 0b101, 0b110, 0b101, 0b101],
        'S' => [0b011, 0b100, 0b010, 0b001, 0b110],
        'T' => [0b111, 0b010, 0b010, 0b010, 0b010],
        'U' => [0b101, 0b101, 0b101, 0b101, 0b111],
        'W' => [0b101, 0b101, 0b111, 0b111, 0b101],
        'Y' => [0b101, 0b101, 0b010, 0b010, 0b010],
        '/' => [0b001, 0b001, 0b010, 0b100, 0b100],
        ':' => [0b000, 0b010, 0b000, 0b010, 0b000],
        '-' => [0b000, 0b000, 0b111, 0b000, 0b000],
        ' ' => [0, 0, 0, 0, 0],
        _ => [0b111, 0b101, 0b101, 0b101, 0b111],
    }
}
