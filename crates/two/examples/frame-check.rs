//! Emit AdvancedFrame packed floats as little-endian bytes (parity with web/2d/frame.mjs).
use mauri_2d::advanced::{AdvancedFrame, Filter, SpriteOptions};
use std::io::{self, Write};

fn main() {
    let mut frame = AdvancedFrame::new(8);
    frame
        .sprite(
            1.,
            2.,
            3.,
            4.,
            SpriteOptions {
                u: 0.1,
                v: 0.2,
                uw: 0.3,
                vh: 0.4,
                opacity: 0.5,
                pivot_x: 0.25,
                pivot_y: 0.75,
                rotation: 1.5,
                r: 0.2,
                g: 0.4,
                b: 0.6,
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(10., 20., 30., 40., SpriteOptions::default())
        .unwrap();
    frame
        .sprite(
            0.,
            0.,
            8.,
            8.,
            SpriteOptions {
                u: 0.1,
                v: 0.2,
                uw: 0.3,
                vh: 0.4,
                flip_x: true,
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            0.,
            0.,
            8.,
            8.,
            SpriteOptions {
                u: 0.1,
                v: 0.2,
                uw: 0.3,
                vh: 0.4,
                flip_y: true,
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            0.,
            0.,
            8.,
            8.,
            SpriteOptions {
                u: 0.1,
                v: 0.2,
                uw: 0.3,
                vh: 0.4,
                flip_x: true,
                flip_y: true,
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            4.,
            4.,
            16.,
            16.,
            SpriteOptions {
                page: 1,
                flip_x: true,
                opacity: 0.5,
                clip: Some([6, 4, 12, 12]),
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            12.,
            12.,
            16.,
            16.,
            SpriteOptions {
                pivot_x: 0.5,
                pivot_y: 0.5,
                rotation: std::f32::consts::FRAC_PI_2,
                g: 0.5,
                flip_y: true,
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            0.,
            0.,
            2.,
            2.,
            SpriteOptions {
                filter: Filter::Linear,
                ..Default::default()
            },
        )
        .unwrap();

    let mut out = io::stdout().lock();
    for &v in frame.data() {
        out.write_all(&v.to_le_bytes()).unwrap();
    }
}
