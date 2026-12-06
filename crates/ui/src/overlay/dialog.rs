//! Scrollable navigation and settings. The host owns focus, scroll position,
//! native editors and activation. All geometry is in logical points.
use super::*;

#[derive(Deserialize)]
pub struct Dialog {
    pub title: String,
    pub close: Item,
    pub sections: Vec<Item>,
    pub tabs: Vec<Item>,
    pub rows: Vec<Row>,
    pub compact: bool,
    pub scroll: f32,
    pub surface: [u8; 3],
    pub muted: [u8; 3],
}
#[derive(Deserialize)]
pub struct Shortcut {
    pub label: String,
    pub keys: Vec<String>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Row {
    Shortcuts {
        id: String,
        entries: Vec<Shortcut>,
    },
    Text {
        item: Item,
    },
    Heading {
        item: Item,
    },
    Button {
        item: Item,
    },
    Grid {
        items: Vec<Item>,
    },
    Toggle {
        item: Item,
        label: String,
    },
    Select {
        item: Item,
        label: String,
    },
    Slider {
        item: Item,
        label: String,
        value: f32,
    },
    Slot {
        id: String,
    },
}
fn hit(out: &mut Vec<Hit>, id: &str, r: Rect) {
    out.push(Hit {
        id: id.into(),
        rect: [r.left(), r.top(), r.width(), r.height()],
    })
}
fn icon(p: &Painter, i: &Item, c: Pos2, fg: Color32) {
    if i.icon > 0 {
        p.image(
            TextureId::User(u64::from(i.icon - 1)),
            Rect::from_center_size(c, Vec2::splat(22.)),
            Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
            fg,
        );
    }
}
fn focus(p: &Painter, i: &Item, r: Rect, gold: Color32) {
    if i.focus {
        p.rect_stroke(r.expand(2.), 255, (2., gold), StrokeKind::Outside);
    }
}
struct Style {
    bg: Color32,
    ink: Color32,
    gold: Color32,
    lift: Color32,
    hover: Color32,
    muted: Color32,
}
impl Style {
    fn button(
        &self,
        p: &Painter,
        out: &mut Vec<Hit>,
        i: &Item,
        r: Rect,
        vertical: bool,
        left: bool,
        flat: bool,
    ) {
        let fg = if i.selected {
            self.bg
        } else if i.disabled {
            self.muted
        } else {
            self.ink
        };
        let fill = if i.selected {
            self.gold
        } else if i.hot && !i.disabled {
            self.hover
        } else if flat {
            self.bg
        } else {
            self.lift
        };
        pill(p, r, fill);
        focus(p, i, r, self.gold);
        hit(out, &i.id, r);
        if vertical {
            icon(p, i, r.center_top() + vec2(0., 17.), fg);
            text(
                p,
                r.center_bottom() - vec2(0., 14.),
                Align2::CENTER_CENTER,
                &fit(p, &i.text, 12., r.width() - 4.),
                12.,
                fg,
            );
        } else {
            let narrow = flat && r.width() < 165.;
            let font = if narrow { 13. } else { 16. };
            let pad = if i.icon > 0 && narrow {
                icon(p, i, r.left_center() + vec2(18., 0.), fg);
                34.
            } else if i.icon > 0 {
                icon(p, i, r.left_center() + vec2(28., 0.), fg);
                49.
            } else {
                15.
            };
            let (at, align) = if left {
                (r.left_center() + vec2(pad, 0.), Align2::LEFT_CENTER)
            } else {
                (r.center(), Align2::CENTER_CENTER)
            };
            text(
                p,
                at,
                align,
                &fit(
                    p,
                    &i.text,
                    font,
                    r.width() - pad - if narrow { 4. } else { 13. },
                ),
                font,
                fg,
            );
        }
        if i.dot {
            p.circle_filled(r.right_top() + vec2(-10., 9.), 5., self.gold);
        }
    }
}
impl Dialog {
    /// Returns visual hit bounds, including reserved @viewport and @content.
    /// Clip scrolling input to @viewport. Offset its children by scroll when
    /// placing them in a native scroll container. Slot hosts supply their height.
    pub fn show(&self, ctx: &Context, theme: &Theme, bounds: Rect, safe: Rect) -> Vec<Hit> {
        let p = ctx.layer_painter(LayerId::new(Order::Foreground, Id::new("dialog")));
        let s = Style {
            bg: color(theme.panel),
            ink: color(theme.ink),
            gold: color(theme.accent),
            hover: color(theme.hover),
            lift: color(self.surface),
            muted: color(self.muted),
        };
        let mut out = vec![];
        p.rect_filled(bounds, if self.compact { 0 } else { 40 }, s.bg);
        let close = Rect::from_min_size(safe.right_top() - vec2(48., 0.), Vec2::splat(48.));
        text(
            &p,
            safe.left_top() + vec2(0., 24.),
            Align2::LEFT_CENTER,
            &fit(&p, &self.title, 26., safe.width() - 60.),
            if self.compact { 22. } else { 26. },
            s.ink,
        );
        pill(&p, close, if self.close.hot { s.hover } else { s.lift });
        for sign in [-1., 1.] {
            let d = vec2(7., sign * 7.);
            p.line_segment([close.center() - d, close.center() + d], (2., s.ink));
        }
        focus(&p, &self.close, close, s.gold);
        hit(&mut out, &self.close.id, close);
        let mut view = safe;
        view.min.y += if self.compact { 54. } else { 70. };
        if self.compact {
            let vertical = safe.height() > 440.;
            let h = if vertical { 56. } else { 44. };
            let w = (safe.width() + 2.) / self.sections.len().max(1) as f32;
            for (j, i) in self.sections.iter().enumerate() {
                let r = Rect::from_min_size(
                    safe.left_bottom() + vec2(j as f32 * w, -h),
                    vec2(w - 2., h),
                );
                s.button(&p, &mut out, i, r, vertical, !vertical, true);
            }
            view.max.y -= h + 6.;
        } else {
            for (j, i) in self.sections.iter().enumerate() {
                let r =
                    Rect::from_min_size(view.min + vec2(7., 7. + 56. * j as f32), vec2(186., 48.));
                s.button(&p, &mut out, i, r, false, true, true);
            }
            view.min.x += 222.;
        }
        hit(&mut out, "@viewport", view);
        let p = p.with_clip_rect(view);
        let start = view.top() - self.scroll;
        let l = view.left() + 7.;
        let w = (view.width() - 14.).max(1.);
        let mut y = start + 7.;
        let mut x = l;
        for i in &self.tabs {
            let span = (width(&p, &i.text, 16.) + 30.).min(w);
            if x > l && x + span > l + w {
                x = l;
                y += 56.;
            }
            s.button(
                &p,
                &mut out,
                i,
                Rect::from_min_size(pos2(x, y), vec2(span, 48.)),
                false,
                false,
                false,
            );
            x += span + 8.;
        }
        if !self.tabs.is_empty() {
            y += 68.;
        }
        for row in &self.rows {
            match row {
                Row::Text { item: i } | Row::Heading { item: i } => {
                    let title = matches!(row, Row::Heading { .. });
                    if i.text.is_empty() {
                        continue;
                    }
                    if title {
                        y += 5.;
                    }
                    let fg = if title { s.ink } else { s.muted };
                    let galley = p.layout(
                        i.text.clone(),
                        FontId::proportional(if title { 21. } else { 16. }),
                        fg,
                        w,
                    );
                    let r = Rect::from_min_size(pos2(l, y), vec2(w, galley.size().y));
                    p.galley(r.min, galley, fg);
                    hit(&mut out, &i.id, r);
                    y = r.bottom() + 17.;
                }
                Row::Button { item: i } => {
                    let span = (width(&p, &i.text, 16.) + 40.).min(w);
                    s.button(
                        &p,
                        &mut out,
                        i,
                        Rect::from_min_size(pos2(l, y), vec2(span.max(48.), 48.)),
                        false,
                        false,
                        false,
                    );
                    y += 64.;
                }
                Row::Shortcuts { id, entries } => {
                    let top = y;
                    for entry in entries {
                        let widths: Vec<_> = entry
                            .keys
                            .iter()
                            .map(|k| (width(&p, k, 13.) + 15.).max(26.))
                            .collect();
                        let span =
                            widths.iter().sum::<f32>() + 4. * widths.len().saturating_sub(1) as f32;
                        let lines = p.layout(
                            entry.label.clone(),
                            FontId::proportional(15.),
                            s.ink,
                            (w - span - 14.).max(50.),
                        );
                        let h = (lines.size().y + 12.).max(37.);
                        let cy = y + h / 2.;
                        p.galley(pos2(l, cy - lines.size().y / 2.), lines, s.ink);
                        let mut x = l + w - span;
                        for (key, kw) in entry.keys.iter().zip(widths) {
                            let cap = Rect::from_center_size(pos2(x + kw / 2., cy), vec2(kw, 24.));
                            p.rect_filled(cap, 5, Color32::from_white_alpha(30));
                            p.rect_stroke(
                                cap,
                                5,
                                (1., Color32::from_white_alpha(48)),
                                StrokeKind::Inside,
                            );
                            let direction = match key.as_str() {
                                "←" => Some(Vec2::LEFT),
                                "→" => Some(Vec2::RIGHT),
                                "↑" => Some(Vec2::UP),
                                "↓" => Some(Vec2::DOWN),
                                _ => None,
                            };
                            if let Some(d) = direction {
                                let tip = cap.center() + 5. * d;
                                let side = 4. * d.rot90();
                                p.line_segment([cap.center() - 5. * d, tip], (1.5, s.ink));
                                p.add(Shape::line(
                                    vec![tip - 4. * d + side, tip, tip - 4. * d - side],
                                    (1.5, s.ink),
                                ));
                            } else {
                                text(&p, cap.center(), Align2::CENTER_CENTER, key, 13., s.ink);
                            }
                            x += kw + 4.;
                        }
                        y += h;
                    }
                    hit(
                        &mut out,
                        id,
                        Rect::from_min_size(pos2(l, top), vec2(w, y - top)),
                    );
                    y += 12.;
                }
                Row::Grid { items } => {
                    let cols = (((w + 10.) / 230.).floor() as usize).max(1);
                    let span = (w + 10.) / cols as f32;
                    for (j, i) in items.iter().enumerate() {
                        let r = Rect::from_min_size(
                            pos2(l + (j % cols) as f32 * span, y + (j / cols) as f32 * 58.),
                            vec2(span - 10., 48.),
                        );
                        s.button(&p, &mut out, i, r, false, true, false);
                    }
                    y += items.len().div_ceil(cols) as f32 * 58. + 12.;
                }
                Row::Slot { id } => hit(&mut out, id, Rect::from_min_size(pos2(l, y), vec2(w, 0.))),
                Row::Toggle { item: i, label }
                | Row::Slider { item: i, label, .. }
                | Row::Select { item: i, label } => {
                    let target = match row {
                        Row::Toggle { .. } => 54.,
                        Row::Slider { .. } => 190.,
                        _ => (width(&p, &i.text, 16.) + 68.).max(105.),
                    };
                    let stack = target + width(&p, label, 16.) + 18. > w
                        && !matches!(row, Row::Toggle { .. });
                    let span = if stack { w } else { target.min(w) };
                    let galley = p.layout(
                        label.clone(),
                        FontId::proportional(16.),
                        s.ink,
                        if stack { w } else { w - span - 16. },
                    );
                    let line = galley.size().y;
                    let h = if stack { line + 56. } else { line.max(48.) };
                    let label_rect = Rect::from_min_size(
                        pos2(l, if stack { y } else { y + (h - line) / 2. }),
                        vec2(if stack { w } else { w - span - 10. }, line),
                    );
                    p.galley(label_rect.min, galley, s.ink);
                    hit(&mut out, &format!("{}:label", i.id), label_rect);
                    let r = Rect::from_min_size(pos2(l + w - span, y + h - 48.), vec2(span, 48.));
                    hit(&mut out, &i.id, r);
                    focus(&p, i, r, s.gold);
                    match row {
                        Row::Toggle { .. } => {
                            let track = Rect::from_center_size(r.center(), vec2(54., 32.));
                            pill(&p, track, if i.selected { s.gold } else { s.bg });
                            p.rect_stroke(
                                track,
                                16,
                                (2., if i.selected { s.gold } else { s.muted }),
                                StrokeKind::Inside,
                            );
                            p.circle_filled(
                                r.center() + vec2(if i.selected { 11. } else { -11. }, 0.),
                                10.,
                                if i.selected { s.bg } else { s.ink },
                            );
                        }
                        Row::Slider { value, .. } => {
                            let a = r.left_center() + vec2(8., 0.);
                            let b = r.right_center() - vec2(8., 0.);
                            let knob = a.lerp(b, value.clamp(0., 1.));
                            p.line_segment([a, b], (5., s.hover));
                            p.line_segment([a, knob], (5., s.gold));
                            p.circle_filled(knob, 9., s.gold);
                        }
                        _ => {
                            pill(&p, r, if i.hot { s.hover } else { s.lift });
                            text(
                                &p,
                                r.left_center() + vec2(18., 0.),
                                Align2::LEFT_CENTER,
                                &fit(&p, &i.text, 16., span - 54.),
                                16.,
                                s.ink,
                            );
                            let c = r.right_center() - vec2(22., 0.);
                            p.add(Shape::line(
                                vec![c + vec2(-5., -2.), c + vec2(0., 3.), c + vec2(5., -2.)],
                                (2., s.ink),
                            ));
                        }
                    }
                    y += h + 16.;
                }
            }
        }
        hit(
            &mut out,
            "@content",
            Rect::from_min_size(pos2(view.left(), start), vec2(view.width(), y - start + 7.)),
        );
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn responsive_dialog_scroll_keeps_navigation_fixed() {
        for (w, h, compact) in [(900., 600., false), (390., 844., true), (568., 320., true)] {
            let bounds = Rect::from_min_size(Pos2::ZERO, vec2(w, h));
            let mut d:Dialog=serde_json::from_value(json!({"title":"Settings","close":{"id":"close"},"sections":[{"id":"nav","text":"Settings"}],"tabs":[{"id":"tab","text":"Camera"}],"compact":compact,"scroll":0,"surface":[40,50,60],"muted":[200,210,220],"rows":[{"kind":"toggle","label":"Follow","item":{"id":"auto","selected":true}},{"kind":"slider","label":"Sensitivity","value":0.5,"item":{"id":"speed"}},{"kind":"select","label":"Quality","item":{"id":"quality","text":"Automatic"}}]})).unwrap();
            let theme = Theme {
                panel: [0; 3],
                ink: [255; 3],
                accent: [230; 3],
                hover: [60; 3],
            };
            let ctx = Context::default();
            let render = |d: &Dialog| {
                let mut hits = vec![];
                let _ = ctx.run(
                    RawInput {
                        screen_rect: Some(bounds),
                        ..Default::default()
                    },
                    |ctx| hits = d.show(ctx, &theme, bounds, bounds.shrink(12.)),
                );
                hits
            };
            let a = render(&d);
            d.scroll = 67.;
            let b = render(&d);
            let rect = |hits: &[Hit], id: &str| hits.iter().find(|v| v.id == id).unwrap().rect;
            for id in ["close", "nav", "@viewport"] {
                assert_eq!(rect(&a, id), rect(&b, id))
            }
            for id in ["tab", "auto", "speed", "quality"] {
                let r = rect(&a, id);
                assert!(r[2] >= 44. && r[3] >= 44. && r[0] + r[2] <= w);
                assert_eq!(r[1] - 67., rect(&b, id)[1]);
            }
            assert!(rect(&a, "@content")[3] > rect(&a, "quality")[3]);
        }
    }
}
