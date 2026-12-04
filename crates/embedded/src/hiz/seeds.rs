//! Choose foreground ranges from any opaque geometry, including instanced
//! meshes. Projected bounds only prioritize work. Only actual raster samples
//! (or separately supplied trusted solids) can establish occlusion.
use super::*;
use glam::Vec2;

fn importance(view: Mat4, q: &Query) -> f32 {
    if q.args[2] == 0 {
        // Unbounded geometry can still seed depth when no bounds are available.
        return 0.;
    }
    let mut lo = Vec2::ONE;
    let mut hi = -Vec2::ONE;
    let mut far = 0f32;
    let mut crosses_eye = false;
    for x in [q.lo[0], q.hi[0]] {
        for y in [q.lo[1], q.hi[1]] {
            for z in [q.lo[2], q.hi[2]] {
                let p = view * Vec3::new(x, y, z).extend(1.);
                if p.w <= 0.0001 {
                    crosses_eye = true;
                    continue;
                }
                let ndc = p.truncate() / p.w;
                lo = lo.min(ndc.truncate());
                hi = hi.max(ndc.truncate());
                far = far.max(ndc.z);
            }
        }
    }
    let size = if crosses_eye {
        Vec2::splat(2.)
    } else {
        (hi.min(Vec2::ONE) - lo.max(-Vec2::ONE)).max(Vec2::ZERO)
    };
    // Standard near=0, far=1 depth. Penalize large boxes spanning the horizon.
    size.x * size.y * (1.001 - far.min(1.))
}

fn triangles(q: &Query) -> u64 {
    u64::from(q.args[0] / 3) * u64::from(q.args[1])
}

// A single merged batch can contain the entire scene. Seed a contiguous
// foreground interval and compact its neighbors independently. No geometry
// copies or per-cell draws. Always leave at least one candidate when possible.
fn window(scores: &[f32], queries: &[Query], budget: u64) -> Range<usize> {
    let peak = scores.iter().copied().fold(0., f32::max);
    let mut best = 0..1;
    let (mut left, mut cost, mut sum, mut highest) = (0, 0u64, 0f64, -1f64);
    for (right, (&score, q)) in scores.iter().zip(queries).enumerate() {
        if score < peak * 0.1 {
            left = right + 1;
            cost = 0;
            sum = 0.;
            continue;
        }
        cost += triangles(q);
        sum += f64::from(score);
        while left < right && (cost > budget || right + 1 - left == scores.len()) {
            cost -= triangles(&queries[left]);
            sum -= f64::from(scores[left]);
            left += 1;
        }
        if sum > highest {
            highest = sum;
            best = left..right + 1;
        }
    }
    best
}

impl Binding {
    fn slice(&self, queries: &[Query], range: Range<u32>, early: bool) -> Self {
        let mut b = self.clone();
        let slot = usize::from(!self.local);
        let data = if self.local {
            &mut b.indices
        } else {
            &mut b.instances
        };
        let stride = (data.end - data.start) / u64::from(b.counts[slot]);
        let count = |r: Range<u32>| {
            queries[r.start as usize..r.end as usize]
                .iter()
                .map(|q| q.args[slot])
                .sum::<u32>()
        };
        data.start += stride * u64::from(count(self.queries.start..range.start));
        b.counts[slot] = count(range.clone());
        data.end = data.start + stride * u64::from(b.counts[slot]);
        b.queries = range;
        b.early = early;
        b
    }
}

pub(super) fn select(view: Mat4, bindings: &mut Vec<Binding>, queries: &mut [Query]) {
    let scores: Vec<_> = queries.iter().map(|q| importance(view, q)).collect();
    let mut ranked = Vec::with_capacity(bindings.len());
    let mut total = 0;
    for (i, b) in bindings.iter().enumerate() {
        let r = b.queries.start as usize..b.queries.end as usize;
        if r.is_empty() {
            continue;
        }
        let cost = queries[r.clone()].iter().map(triangles).sum::<u64>();
        let peak = scores[r].iter().copied().fold(0., f32::max);
        total += cost;
        ranked.push((i, peak, cost));
    }
    ranked.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then(a.2.cmp(&b.2)).then(a.0.cmp(&b.0)));
    let mut budget = total / 3;
    let mut split = None;
    let mut selected = 0;
    let mut remaining = queries.len();
    for (i, score, cost) in ranked {
        let b = &bindings[i];
        if selected >= 4 || remaining <= 1 {
            break;
        }
        if selected > 0 && (score == 0. || budget == 0) {
            break;
        }
        if cost <= budget && b.queries.len() < remaining {
            remaining -= b.queries.len();
            budget -= cost;
            bindings[i].early = true;
        } else if split.is_none() && b.queries.len() > 1 {
            let r = b.queries.start as usize..b.queries.end as usize;
            let w = window(&scores[r.clone()], &queries[r], budget);
            let first = b.queries.start + w.start as u32;
            let end = b.queries.start + w.end as u32;
            let cost = queries[first as usize..end as usize]
                .iter()
                .map(triangles)
                .sum::<u64>();
            if cost > budget && selected > 0 {
                continue;
            }
            budget = budget.saturating_sub(cost);
            remaining -= w.len();
            split = Some((i, first, end));
        } else if selected == 0 {
            remaining -= b.queries.len();
            budget = budget.saturating_sub(cost);
            bindings[i].early = true;
        } else {
            continue;
        }
        selected += 1;
    }
    // Delay the splice so ranked indices stay valid. Preserve the relative
    // order of every late draw, including the two sides of a split batch.
    if let Some((i, first, end)) = split {
        let b = bindings[i].clone();
        let parts = [
            (b.queries.start..first, false),
            (first..end, true),
            (end..b.queries.end, false),
        ]
        .into_iter()
        .filter(|(range, _)| !range.is_empty())
        .map(|(range, early)| b.slice(queries, range, early));
        bindings.splice(i..=i, parts);
    }
    for b in bindings.iter().filter(|b| b.early) {
        for q in &mut queries[b.queries.start as usize..b.queries.end as usize] {
            q.args[2] = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query(radius: f32, z: f32, triangles: u32) -> Query {
        Query {
            lo: [-radius, -radius, z, 0.],
            hi: [radius, radius, z, 0.],
            args: [3 * triangles, 1, 1, 0],
        }
    }

    #[test]
    fn priority_tracks_projected_area_and_depth_instead_of_triangle_count() {
        let near = query(0.5, 0.2, 1);
        let far = query(0.5, 0.9, 500);
        let small = query(0.05, 0.2, 500);
        let mut moving = near;
        moving.args[2] = 0;
        let score = |q| importance(Mat4::IDENTITY, q);
        assert!(score(&near) > score(&far));
        assert!(score(&near) > score(&small));
        assert_eq!(score(&moving), 0.);
    }

    #[test]
    fn seed_window_respects_span_boundaries_and_leaves_late_work() {
        let q = [query(1., 0.2, 2); 4];
        assert_eq!(window(&[0., 3., 2., 1.], &q, 4), 1..3);
        assert_eq!(window(&[0., 3., 2., 1.], &q, 1), 1..2);
        assert_eq!(window(&[1.; 4], &q, 20), 0..3);
        assert_eq!(window(&[0.; 4], &q, 20), 0..1);
    }
}
