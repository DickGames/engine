//! Portable overlay primitives. Hosts bind semantic controls to the returned
//! logical hit rectangles and supply icons as premultiplied user textures.
pub mod dialog;
pub mod guidance;
use egui::*;
use serde::{Deserialize, Serialize};
#[derive(Deserialize)]
pub struct Theme {
    pub panel: [u8; 3],
    pub ink: [u8; 3],
    pub accent: [u8; 3],
    pub hover: [u8; 3],
}
#[derive(Deserialize)]
pub struct Overlay {
    pub theme: Theme,
    pub groups: Vec<Group>,
}
#[derive(Deserialize)]
pub struct Group {
    #[serde(default)]
    pub opacity: Option<f32>,
    #[serde(default)]
    pub compact: bool,
    #[serde(default)]
    pub backdrop: String,
    pub kind: Kind,
    pub anchor: [f32; 2],
    pub offset: [f32; 2],
    pub items: Vec<Item>,
    #[serde(default)]
    pub caption: String,
    #[serde(default)]
    pub radius: f32,
    #[serde(default)]
    pub reserve: f32,
    #[serde(default)]
    pub elapsed: Option<f32>,
}
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Bar,
    Prompt,
    Label,
    Menu,
    Fan,
}
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Item {
    pub id: String,
    pub text: String,
    pub key: String,
    pub icon: u32,
    pub original: bool,
    pub size: f32,
    pub selected: bool,
    pub hot: bool,
    pub focus: bool,
    pub badge: String,
    pub dot: bool,
    pub disabled: bool,
}
#[derive(Serialize)]
pub struct Hit {
    pub id: String,
    pub rect: [f32; 4],
}
fn color([r, g, b]: [u8; 3]) -> Color32 {
    Color32::from_rgb(r, g, b)
}
fn pill(p: &Painter, r: Rect, c: Color32) {
    p.rect_filled(r, 255, c);
}
fn shadow(p: &Painter, r: Rect, round: u8) {
    for d in [8., 5., 2.] {
        p.rect_filled(
            r.translate(vec2(0., 3.)).expand(d),
            round,
            Color32::from_black_alpha(11),
        );
    }
}
fn width(p: &Painter, s: &str, n: f32) -> f32 {
    p.layout_no_wrap(s.into(), FontId::proportional(n), Color32::WHITE)
        .size()
        .x
        .ceil()
}
fn text(p: &Painter, at: Pos2, align: Align2, s: &str, n: f32, c: Color32) {
    p.text(at, align, s, FontId::proportional(n), c);
}
fn fit(p: &Painter, s: &str, n: f32, w: f32) -> String {
    if width(p, s, n) <= w {
        return s.into();
    }
    let mut out = String::new();
    for ch in s.chars() {
        if width(p, &format!("{out}{ch}…"), n) > w {
            break;
        }
        out.push(ch)
    }
    out.push('…');
    out
}
impl Overlay {
    /// Paint inside Context::run. Anchors are fractions of the usable rectangle.
    pub fn show(&self, ctx: &Context, safe: Rect) -> Vec<Hit> {
        let p = ctx.layer_painter(LayerId::new(Order::Foreground, Id::new("overlay")));
        let (bg, ink, gold, hover) = (
            color(self.theme.panel),
            color(self.theme.ink),
            color(self.theme.accent),
            color(self.theme.hover),
        );
        let mut hits = vec![];
        for g in &self.groups {
            let mut p = p.clone();
            p.set_opacity(g.opacity.unwrap_or(1.).clamp(0., 1.));
            let n = g.items.len();
            if n == 0 {
                continue;
            }
            let a = vec2(g.anchor[0], g.anchor[1]);
            let origin = safe.min + safe.size() * a + Vec2::from(g.offset);
            let place = |size: Vec2| Rect::from_min_size(origin - size * a, size);
            let mut rects = vec![];
            match g.kind {
                Kind::Prompt => {
                    let limit =
                        ((safe.width() - g.reserve - 8. * (n - 1) as f32) / n as f32).max(48.);
                    let widths: Vec<_> = g
                        .items
                        .iter()
                        .map(|i| {
                            let icon = if i.icon > 0 { 26. } else { 0. };
                            let key = if i.key.is_empty() {
                                0.
                            } else {
                                width(&p, &i.key, 13.) + 22.
                            };
                            (26. + icon + key + width(&p, &i.text, 14.)
                                - if g.compact { 14. } else { 0. })
                            .clamp(48., limit)
                        })
                        .collect();
                    let mut x =
                        place(vec2(widths.iter().sum::<f32>() + 8. * (n - 1) as f32, 48.)).min;
                    for w in widths {
                        rects.push(Rect::from_min_size(x, vec2(w, 48.)));
                        x.x += w + 8.;
                    }
                }
                Kind::Bar => {
                    let widths: Vec<_> = g
                        .items
                        .iter()
                        .map(|i| {
                            if i.text.is_empty() {
                                48.
                            } else {
                                width(&p, &i.text, 16.) + 32.
                            }
                        })
                        .collect();
                    let mut x =
                        place(vec2(widths.iter().sum::<f32>() + 8. * (n - 1) as f32, 48.)).min;
                    for w in widths {
                        rects.push(Rect::from_min_size(x, vec2(w, 48.)));
                        x.x += w + 8.;
                    }
                }
                Kind::Label => {
                    let mut widths: Vec<_> = g
                        .items
                        .iter()
                        .map(|i| width(&p, &i.text, 14.) + if i.icon > 0 { 42. } else { 21. })
                        .collect();
                    let w = widths
                        .iter()
                        .sum::<f32>()
                        .min((safe.width() - g.reserve).max(84.));
                    widths[0] = (w - widths.iter().skip(1).sum::<f32>()).max(1.);
                    let r = place(vec2(w, 48.));
                    let bgrect = Rect::from_center_size(r.center(), vec2(w, 31.));
                    pill(&p, bgrect, bg);
                    let mut x = r.min;
                    for w in widths {
                        rects.push(Rect::from_min_size(x, vec2(w, 48.)));
                        x.x += w;
                    }
                }
                Kind::Menu => {
                    let cols = if safe.height() < 430. && safe.width() > 480. {
                        2
                    } else {
                        1
                    };
                    let rows = n.div_ceil(cols);
                    let h = ((origin.y - safe.top() - 16.) / rows as f32).clamp(36., 52.);
                    let w = (g
                        .items
                        .iter()
                        .map(|i| width(&p, &i.text, 16.) + 100.)
                        .fold(204., f32::max))
                    .min((safe.width() - 20.) / cols as f32);
                    let r = place(vec2(w * cols as f32 + 20., h * rows as f32 + 16.));
                    if !g.backdrop.is_empty() {
                        hits.push(Hit {
                            id: g.backdrop.clone(),
                            rect: [r.left(), r.top(), r.width(), r.height()],
                        });
                    }
                    shadow(&p, r, 29);
                    p.rect_filled(r, 29, bg);
                    for j in 0..n {
                        rects.push(Rect::from_min_size(
                            r.min + vec2(10. + (j % cols) as f32 * w, 10. + (j / cols) as f32 * h),
                            vec2(w, h - 4.),
                        ))
                    }
                }
                Kind::Fan => {
                    let radius = g
                        .radius
                        .min(origin.x - safe.left() - 26.)
                        .min(origin.y - safe.top() - 26.);
                    for j in 0..n {
                        let t = if n == 1 {
                            0.5
                        } else {
                            j as f32 / (n - 1) as f32
                        };
                        let angle = t * std::f32::consts::FRAC_PI_2;
                        let u = g
                            .elapsed
                            .map_or(1., |ms| ((ms - j as f32 * 26.) / 230.).clamp(0., 1.));
                        let k = if u < 0.76 {
                            1.07 * (1. - (1. - u / 0.76).powi(3))
                        } else {
                            1. + 0.07 * (1. - u) / 0.24
                        };
                        let center = safe
                            .shrink(26.)
                            .clamp(origin - vec2(angle.cos(), angle.sin()) * radius * k);
                        rects.push(Rect::from_center_size(
                            center,
                            Vec2::splat(52. * (0.35 + 0.65 * k)),
                        ));
                    }
                    let c = origin - Vec2::splat(radius * 0.39);
                    let label = fit(&p, &g.caption, 14., 98.);
                    pill(
                        &p,
                        Rect::from_center_size(c, vec2(width(&p, &label, 14.) + 22., 28.)),
                        bg,
                    );
                    text(&p, c, Align2::CENTER_CENTER, &label, 14., ink);
                }
            }
            for (i, r) in g.items.iter().zip(rects) {
                let c = r.center();
                let fg = if i.selected { bg } else { ink };
                let fill = if i.selected {
                    gold
                } else if !i.disabled && (i.hot || i.focus) {
                    hover
                } else {
                    bg
                };
                let hit = r;
                let r = if g.kind == Kind::Bar && g.compact && i.text.is_empty() {
                    compact_icon_rect(hit)
                } else if g.kind == Kind::Prompt {
                    r.shrink2(vec2(0., if g.compact { 8. } else { 5. }))
                } else {
                    r
                };
                if g.kind != Kind::Label {
                    if matches!(g.kind, Kind::Bar | Kind::Fan) {
                        shadow(&p, r, 255)
                    }
                    pill(&p, r, fill);
                    if g.kind == Kind::Fan {
                        p.rect_stroke(
                            r,
                            255,
                            (1., Color32::from_white_alpha(48)),
                            StrokeKind::Inside,
                        );
                    }
                }
                if i.focus || (g.kind == Kind::Fan && i.hot && !i.disabled) {
                    p.rect_stroke(r.expand(2.), 255, (3., gold), StrokeKind::Outside);
                }
                let mut ic = c;
                let mut tint = fg;
                match g.kind {
                    Kind::Prompt => {
                        let mut x = r.left() + if g.compact { 8. } else { 13. };
                        if i.icon > 0 {
                            ic.x = x + 10.;
                            x += if g.compact { 22. } else { 26. };
                        }
                        let mut end = r.right() - if g.compact { 8. } else { 13. };
                        if !i.key.is_empty() {
                            let w = width(&p, &i.key, 13.) + 13.;
                            let k = Rect::from_center_size(pos2(end - w / 2., c.y), vec2(w, 23.));
                            p.rect_filled(k, 5, fg.gamma_multiply(0.15));
                            text(
                                &p,
                                k.center(),
                                Align2::CENTER_CENTER,
                                &i.key,
                                13.,
                                if i.selected { fg } else { gold },
                            );
                            end -= w + 9.;
                        }
                        text(
                            &p,
                            pos2(x, c.y),
                            Align2::LEFT_CENTER,
                            &fit(&p, &i.text, 14., (end - x).max(0.)),
                            14.,
                            fg,
                        );
                    }
                    Kind::Menu => {
                        ic.x = r.left() + 24.;
                        text(
                            &p,
                            pos2(r.left() + 47., c.y),
                            Align2::LEFT_CENTER,
                            &fit(&p, &i.text, 16., r.width() - 92.),
                            16.,
                            fg,
                        );
                        let key =
                            Rect::from_center_size(pos2(r.right() - 26., c.y), vec2(24., 22.));
                        p.rect_filled(
                            key,
                            5,
                            if i.selected {
                                Color32::from_black_alpha(24)
                            } else {
                                Color32::from_white_alpha(32)
                            },
                        );
                        p.rect_stroke(
                            key,
                            5,
                            (1., Color32::from_white_alpha(44)),
                            StrokeKind::Inside,
                        );
                        text(&p, key.center(), Align2::CENTER_CENTER, &i.key, 13., fg);
                    }
                    Kind::Label => {
                        let x = if i.icon > 0 {
                            tint = gold;
                            ic.x = r.left() + 15.;
                            p.vline(
                                r.left(),
                                c.y - 7.5..=c.y + 7.5,
                                (1., Color32::from_white_alpha(85)),
                            );
                            33.
                        } else {
                            10.
                        };
                        text(
                            &p,
                            pos2(r.left() + x, c.y),
                            Align2::LEFT_CENTER,
                            &fit(&p, &i.text, 14., r.width() - x - 7.),
                            14.,
                            ink,
                        );
                    }
                    _ => text(&p, c, Align2::CENTER_CENTER, &i.text, 16., fg),
                }
                if i.icon > 0 {
                    let size = i.size
                        * if g.kind == Kind::Fan {
                            r.width() / 52.
                        } else {
                            1.
                        };
                    p.image(
                        TextureId::User(u64::from(i.icon - 1)),
                        Rect::from_center_size(ic, Vec2::splat(size)),
                        Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                        if i.original { Color32::WHITE } else { tint },
                    );
                }
                if i.disabled {
                    pill(&p, r, bg.gamma_multiply(0.52));
                }
                if !i.badge.is_empty() {
                    let b = Rect::from_center_size(
                        r.right_top() + vec2(-7., 7.),
                        vec2(width(&p, &i.badge, 13.) + 12., 22.),
                    );
                    pill(&p, b, gold);
                    text(&p, b.center(), Align2::CENTER_CENTER, &i.badge, 13., bg);
                }
                if i.dot {
                    p.circle_filled(
                        r.right_top() + vec2(-4., 10.),
                        5.,
                        Color32::from_rgb(255, 184, 81),
                    );
                }
                hits.push(Hit {
                    id: i.id.clone(),
                    rect: [hit.left(), hit.top(), hit.width(), hit.height()],
                });
            }
        }
        hits
    }
}
// Compact icon bars keep the original pointer target and keyboard geometry.
fn compact_icon_rect(hit: Rect) -> Rect {
    Rect::from_center_size(hit.center(), Vec2::splat(32.))
}

#[cfg(target_arch = "wasm32")]
mod browser;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn compact_icons_keep_full_touch_targets() {
        let overlay: Overlay = serde_json::from_value(json!({"theme":{"panel":[0,0,0],"ink":[255,255,255],"hover":[60,60,60],"accent":[255,210,110]},"groups":[
            {"kind":"bar","compact":true,"anchor":[0,1],"offset":[0,0],"items":[{"id":"jump","icon":1}]}
        ]})).unwrap();
        let ctx = Context::default();
        let safe = Rect::from_min_size(Pos2::ZERO, vec2(390., 844.));
        let mut hits = vec![];
        let _ = ctx.run(Default::default(), |ctx| hits = overlay.show(ctx, safe));
        assert_eq!(hits[0].rect, [0., 796., 48., 48.]);
        let hit = Rect::from_min_size(pos2(0., 796.), Vec2::splat(48.));
        let icon = compact_icon_rect(hit);
        assert_eq!(icon.center(), hit.center());
        assert_eq!(icon.size(), Vec2::splat(32.));
    }

    #[test]
    fn menu_and_fan_share_safe_coordinates() {
        for (w, h) in [(390., 844.), (568., 320.), (1280., 720.)] {
            let items: Vec<_> = (0..5)
                .map(|i| json!({"id":i.to_string(),"text":"Обзор","key":"C"}))
                .collect();
            let overlay:Overlay=serde_json::from_value(json!({"theme":{"panel":[0,0,0],"ink":[255,255,255],"accent":[255,210,110],"hover":[50,60,70]},"groups":[
 {"kind":"menu","anchor":[1,1],"offset":[0,-58],"items":items},
 {"kind":"fan","anchor":[1,1],"offset":[-24,if h<341.{-24}else{-84}],"radius":152,"items":items}
 ]})).unwrap();
            let ctx = Context::default();
            let safe = Rect::from_min_max(pos2(22., 30.), pos2(w - 22., h - 20.));
            let mut hits = vec![];
            let _ = ctx.run(Default::default(), |ctx| hits = overlay.show(ctx, safe));
            assert_eq!(hits.len(), 10);
            for hit in &hits {
                let [x, y, w, h] = hit.rect;
                assert!(safe.contains(pos2(x, y)) && safe.contains(pos2(x + w, y + h)));
            }
            for group in hits.chunks(5) {
                for (j, a) in group.iter().enumerate() {
                    for b in &group[..j] {
                        let [x, y, w, h] = a.rect;
                        let [u, v, s, t] = b.rect;
                        if group[0].rect[2] == 52. {
                            assert!((x - u).hypot(y - v) >= 52.);
                        } else {
                            assert!(x + w <= u || u + s <= x || y + h <= v || v + t <= y);
                        }
                    }
                }
            }
        }
    }
}
