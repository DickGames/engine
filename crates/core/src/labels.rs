//! Bottom-centred rectangles in CSS pixels. Supply candidates in priority order.
//! Defer expensive visibility tests until a label has free screen space.

/// One screen-space label candidate or placement.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Label {
    pub id: u32,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Clears `out` and reuses its capacity. Ordered selection with the same
/// clipping, spacing, and lazy occlusion as `web/screen-labels.mjs`.
pub fn place(
    candidates: impl IntoIterator<Item = Label>,
    width: f64,
    height: f64,
    gap: f64,
    out: &mut Vec<Label>,
    mut visible: impl FnMut(&Label) -> bool,
) {
    out.clear();
    for item in candidates {
        let Label { x, y, w, h, .. } = item;
        if ![x, y, w, h].into_iter().all(f64::is_finite)
            || w <= 0.
            || h <= 0.
            || x + w / 2. <= 0.
            || x - w / 2. >= width
            || y <= 0.
            || y - h >= height
        {
            continue;
        }
        if out.iter().any(|p| {
            (x - p.x).abs() < (w + p.w) / 2. + gap && y - h < p.y + gap && p.y - p.h < y + gap
        }) {
            continue;
        }
        if visible(&item) {
            out.push(item);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn label(id: u32, x: f64, y: f64, w: f64, h: f64) -> Label {
        Label { id, x, y, w, h }
    }

    #[test]
    fn clips_and_rejects_invalid_geometry() {
        let mut out = vec![label(99, 0., 0., 1., 1.)];
        place(
            [
                label(1, -20., 40., 40., 20.),
                label(2, 30., f64::NAN, 40., 20.),
                label(3, 30., 40., 0., 20.),
                label(4, 30., 40., 40., -1.),
                label(5, 30., 40., 40., 20.),
            ],
            100.,
            100.,
            2.,
            &mut out,
            |_| true,
        );
        assert_eq!(out, [label(5, 30., 40., 40., 20.)]);
    }

    #[test]
    fn priority_order_and_spacing() {
        let a = label(1, 30., 40., 40., 20.);
        let b = label(2, 71., 40., 40., 20.);
        let c = label(3, 30., 63., 40., 20.);
        let mut out = Vec::new();
        place([a, b, c], 100., 100., 2., &mut out, |_| true);
        assert_eq!(out, [a, c]);

        out.clear();
        place([b, a], 100., 100., 2., &mut out, |_| true);
        assert_eq!(out, [b]);
    }

    #[test]
    fn occlusion_runs_only_after_fit() {
        let mut checks = 0;
        let a = label(1, 2., 10., 30., 20.);
        let rows: Vec<_> = (0..1000).map(|id| Label { id, ..a }).collect();
        let mut out = Vec::new();
        place(rows.iter().copied(), 100., 100., 0., &mut out, |_| {
            checks += 1;
            checks > 1
        });
        assert_eq!(out, [Label { id: 1, ..a }]);
        assert_eq!(checks, 2);

        place([], 100., 100., 0., &mut out, |_| true);
        assert!(out.is_empty());
    }

    #[test]
    fn reuses_caller_capacity() {
        let mut out = Vec::with_capacity(8);
        out.extend_from_slice(&[label(0, 0., 0., 1., 1.); 3]);
        let capacity = out.capacity();
        place(
            [label(1, 30., 40., 40., 20.)],
            100.,
            100.,
            0.,
            &mut out,
            |_| true,
        );
        assert_eq!(out.len(), 1);
        assert!(out.capacity() >= capacity);
    }
}
