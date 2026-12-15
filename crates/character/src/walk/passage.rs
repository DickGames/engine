//! Narrow passage arbitration in local metres. The host supplies only mutually
//! visible occupants, checks the proposed paths and owns the simulation clock.
mod detection;
pub use detection::{PassageDiscovery, PassageProbe, ProbePath, Walker};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug)]
pub struct Occupant {
    pub id: u32,
    pub lateral: f32,
    pub depth: f32,
    /// Extents from the pivot, including any carried shape.
    pub left: f32,
    pub right: f32,
    pub length: f32,
    /// Signed requested speed along the inward axis.
    pub approach: f32,
    pub movable: bool,
}
impl Occupant {
    fn entering(self) -> bool {
        self.approach.abs() > 0.25 && self.approach * self.depth < 0.
    }
    fn inside(self) -> bool {
        self.depth.abs() <= self.length + 0.12
    }
    fn apart(self, b: Self) -> bool {
        self.lateral + self.right + 0.018 < b.lateral - b.left
            || b.lateral + b.right + 0.018 < self.lateral - self.left
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Order {
    Cross { lane: f32 },
    GiveWay { lane: f32, depth: f32 },
    Wait,
}
#[derive(Clone, Copy)]
struct Ticket {
    id: u32,
    sign: f32,
    since: u64,
    depth: f32,
    stalled: u64,
}
#[derive(Default)]
pub struct PassageQueue {
    active: Option<Ticket>,
    arrival: BTreeMap<u32, u64>,
    prefer: i8,
    lanes: BTreeMap<u32, f32>,
}
impl PassageQueue {
    pub fn owner(&self) -> Option<u32> {
        self.active.map(|t| t.id)
    }
    /// Increasing depth means entering. On the first tie, exits win. A
    /// completed crossing gives the opposite queue the next turn.
    pub fn plan(
        &mut self,
        tick: u64,
        delay: u64,
        bounds: [f32; 2],
        agents: &[Occupant],
    ) -> Vec<(u32, Order)> {
        let mut orders = Vec::new();
        self.arrival
            .retain(|id, _| agents.iter().any(|a| a.id == *id && a.entering()));
        for a in agents.iter().filter(|a| a.entering()) {
            self.arrival.entry(a.id).or_insert(tick);
        }
        if let Some(t) = self.active {
            let p = agents.iter().find(|a| a.id == t.id);
            let done = p.is_none_or(|a| a.depth * t.sign > a.length + 0.36);
            if done
                || p.is_some_and(|a| a.approach * t.sign <= 0.25)
                || tick.saturating_sub(t.since) > delay * 10
            {
                if done {
                    self.prefer = -t.sign as i8;
                }
                self.active = None;
                self.lanes.clear();
            }
        }
        if self.active.is_none() {
            let priority = if self.prefer == 0 { -1 } else { self.prefer };
            let winner = agents
                .iter()
                .filter(|a| a.entering() || a.inside() && a.approach.abs() > 0.25)
                .min_by_key(|a| {
                    (
                        !a.inside(),
                        a.approach.signum() as i8 != priority,
                        self.arrival.get(&a.id).copied().unwrap_or(tick),
                        a.id,
                    )
                });
            let Some(w) = winner else { return orders };
            if !agents
                .iter()
                .any(|b| b.id != w.id && !w.apart(*b) && (b.depth - w.depth) * w.approach > 0.)
            {
                return orders;
            }
            self.active = Some(Ticket {
                id: w.id,
                sign: w.approach.signum(),
                since: tick,
                depth: w.depth,
                stalled: tick,
            });
        }
        let t = self.active.as_mut().unwrap();
        let a = *agents.iter().find(|a| a.id == t.id).unwrap();
        if (a.depth - t.depth) * t.sign > 0.08 {
            t.stalled = tick;
            t.depth = a.depth;
        }
        let [lo, hi] = bounds;
        let mut lane = self.lanes.get(&a.id).copied().unwrap_or(a.lateral);
        let mut blockers: Vec<_> = agents
            .iter()
            .copied()
            .filter(|b| b.id != a.id && (b.depth - a.depth) * t.sign > -0.05)
            .collect();
        blockers.sort_by(|b, c| {
            ((b.depth - a.depth) * t.sign)
                .total_cmp(&((c.depth - a.depth) * t.sign))
                .then(b.id.cmp(&c.id))
        });
        let mut clearing_landing = false;
        for b in blockers {
            if (Occupant { lateral: lane, ..a }).apart(b) && !self.lanes.contains_key(&b.id) {
                continue;
            }
            if b.entering() && !b.inside() {
                orders.push((b.id, Order::Wait));
            }
            if !b.movable || (b.depth - a.depth).abs() > a.length + b.length + 0.36 {
                continue;
            }
            if tick.saturating_sub(t.stalled) < delay {
                continue;
            }
            // Prefer the least sideways displacement. Keep the same lanes
            // across ticks even if a blocker jitters or reverses direction.
            let mut options = Vec::new();
            for right in [true, false] {
                let mine = if right { hi - a.right } else { lo + a.left };
                let other = if right {
                    (mine - a.left - b.right - 0.025).min(b.lateral)
                } else {
                    (mine + a.right + b.left + 0.025).max(b.lateral)
                };
                if mine < lo + a.left
                    || mine > hi - a.right
                    || other < lo + b.left
                    || other > hi - b.right
                    || (other - b.lateral).abs() > 0.35
                    // Leave the same row before stepping into a third body.
                    || agents.iter().any(|c| {
                        c.id != b.id && c.id != a.id
                            && (c.depth - b.depth).abs() < b.length + c.length
                            && !(Occupant { lateral: other, ..b }).apart(*c)
                    })
                    || self
                        .lanes
                        .get(&a.id)
                        .is_some_and(|x| (mine - x).abs() > 0.01)
                {
                    continue;
                }
                options.push((mine, other));
            }
            orders.retain(|(id, _)| *id != b.id);
            if let Some((mine, other)) = options
                .into_iter()
                .min_by(|x, y| (x.1 - b.lateral).abs().total_cmp(&(y.1 - b.lateral).abs()))
            {
                lane = mine;
                self.lanes.insert(a.id, mine);
                let target = *self.lanes.entry(b.id).or_insert(other);
                orders.push((
                    b.id,
                    Order::GiveWay {
                        lane: target,
                        depth: b.depth,
                    },
                ));
            } else {
                // Two loads cannot fit abreast. Back out on the approach
                // side to a landing before attempting to move laterally.
                // Keep the requester back until the landing is clear. Otherwise
                // they follow the retreat, pinning the other player sideways.
                clearing_landing = true;
                let landing = t.sign * (b.length + 0.63);
                if b.depth * t.sign < landing * t.sign - 0.02 {
                    orders.push((
                        b.id,
                        Order::GiveWay {
                            lane: b.lateral,
                            depth: landing,
                        },
                    ));
                } else {
                    let lateral = if b.lateral < 0. { -1. } else { 1. };
                    orders.push((
                        b.id,
                        Order::GiveWay {
                            lane: lane
                                + lateral * (a.left.max(a.right) + b.left.max(b.right) + 0.06),
                            depth: b.depth,
                        },
                    ));
                }
            }
        }
        if clearing_landing {
            orders.push((a.id, Order::Wait));
        } else if self.lanes.contains_key(&a.id) {
            orders.push((a.id, Order::Cross { lane }));
        }
        orders
    }
}

/// A short-lived steering constraint. It cannot inject motion into an idle
/// controller. The host applies passive steps separately on its fixed clock.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, Default)]
pub enum Guidance {
    #[default]
    Free,
    Lane {
        side: [f32; 2],
        goal: [f32; 2],
        forward: [f32; 2],
    },
    Wait {
        inward: [f32; 2],
    },
    Yield {
        goal: [f32; 2],
    },
}
impl Guidance {
    pub fn steer(self, p: [f32; 2], v: [f32; 2]) -> [f32; 2] {
        let dot = |a: [f32; 2], b: [f32; 2]| a[0] * b[0] + a[1] * b[1];
        match self {
            Self::Free => v,
            Self::Yield { .. } => [0.; 2],
            Self::Wait { inward: n } => {
                let d = dot(v, n).max(0.);
                [v[0] - d * n[0], v[1] - d * n[1]]
            }
            Self::Lane {
                side,
                goal,
                forward,
            } => {
                let d = dot(v, forward);
                if d <= 0.05 {
                    return v;
                }
                let speed = v[0].hypot(v[1]);
                let s = (dot([goal[0] - p[0], goal[1] - p[1]], side) * 12.).clamp(-speed, speed);
                let along = (speed * speed - s * s).max(0.).sqrt();
                [
                    forward[0] * along + side[0] * s,
                    forward[1] * along + side[1] * s,
                ]
            }
        }
    }
    pub fn passive_step(self, p: [f32; 2], max: f32) -> [f32; 2] {
        let Self::Yield { goal } = self else {
            return [0.; 2];
        };
        let d = [goal[0] - p[0], goal[1] - p[1]];
        let scale = (max / d[0].hypot(d[1]).max(1e-6)).clamp(0., 1.);
        d.map(|v| v * scale)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn user(id: u32, depth: f32, approach: f32) -> Occupant {
        Occupant {
            id,
            lateral: 0.,
            depth,
            approach,
            left: 0.24,
            right: 0.24,
            length: 0.24,
            movable: true,
        }
    }
    #[test]
    fn pressure_belongs_to_the_requester() {
        let mut q = PassageQueue::default();
        let mut row = [user(1, 0.49, -1.), user(2, 0., 0.)];
        assert!(q.plan(10, 36, [-0.55, 0.65], &row).is_empty());
        row[1].id = 3;
        let plan = q.plan(46, 36, [-0.55, 0.65], &row);
        assert!(
            plan.iter()
                .any(|(id, o)| *id == 3 && matches!(o,Order::GiveWay{lane,..} if lane.abs()<=0.35))
        );
        row[0].approach = 0.;
        assert!(q.plan(47, 36, [-0.55, 0.65], &row).is_empty());
        assert!(q.owner().is_none());
    }
    #[test]
    fn do_not_follow_a_retreating_blocker_onto_the_landing() {
        let mut q = PassageQueue::default();
        let mut row = [user(1, 0.43, -1.), user(2, 0., 0.), user(3, 0., 0.)];
        row[1].lateral = -0.26;
        row[2].lateral = 0.26;
        q.plan(0, 36, [-0.57, 0.65], &row);
        let plan = q.plan(36, 36, [-0.57, 0.65], &row);
        assert!(plan.contains(&(1, Order::Wait)));
        assert!(
            plan.iter()
                .any(|&(id, o)| id == 3 && matches!(o,Order::GiveWay{depth,..} if depth < -0.6))
        );
        row[2].depth = -0.87;
        let plan = q.plan(76, 36, [-0.57, 0.65], &row);
        assert!(
            plan.iter()
                .any(|&(id, o)| id == 1 && matches!(o, Order::Cross { .. }))
        );
    }
    #[test]
    fn exit_wins_then_entry() {
        let mut q = PassageQueue::default();
        let mut row = [user(1, -0.7, 1.), user(2, 0.7, -1.)];
        q.plan(0, 36, [-0.6, 0.6], &row);
        assert_eq!(q.owner(), Some(2));
        row[1] = user(3, 0.7, -1.);
        q.plan(1, 36, [-0.6, 0.6], &row);
        assert_eq!(q.owner(), Some(1));
    }
}

/// Bias only converging, almost head-on walkers, never a stationary pivot.
/// X/Z is right handed, so right of +Z is -X when walking into the scene.
pub fn pass_right(v: [f32; 2], peers: impl IntoIterator<Item = ([f32; 2], [f32; 2])>) -> [f32; 2] {
    let speed = v[0].hypot(v[1]);
    if speed < 0.1 {
        return v;
    }
    let [x, z] = v.map(|a| a / speed);
    let mut amount = 0f32;
    for ([dx, dz], [vx, vz]) in peers {
        let forward = dx * x + dz * z;
        let across = -dx * z + dz * x;
        if !(0.05..1.6).contains(&forward) || x * vx + z * vz > -0.35 || across.abs() > 0.54 {
            continue;
        }
        // Keep an already open left side rather than cutting across a peer.
        let turn = if across > 0.12 { -1. } else { 1. };
        let strength = ((1.6 - forward) * 0.65).clamp(0., 0.6);
        if strength > amount.abs() {
            amount = strength * turn
        }
    }
    let along = (1. - amount * amount).sqrt();
    [
        speed * (x * along - z * amount),
        speed * (z * along + x * amount),
    ]
}
#[test]
fn facing_walkers_bias_opposite_sides_without_speed_boost() {
    let a = pass_right([0., 2.], [([0., 0.7], [0., -2.])]);
    let b = pass_right([0., -2.], [([0., -0.7], [0., 2.])]);
    assert!(a[0] < 0. && b[0] > 0. && a[0].hypot(a[1]) <= 2.00001);
    assert_eq!(pass_right([0., 2.], [([0., 0.7], [0., 0.])]), [0., 2.]);
}
