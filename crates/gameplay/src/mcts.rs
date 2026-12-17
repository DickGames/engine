//! Seeded UCT over the same game interface as alpha-beta.
use crate::utility::Game;

struct Node<S, A> {
    state: S,
    pending: Vec<A>,
    children: Vec<usize>,
    incoming: Option<A>,
    visits: u32,
    sum: f64,
}
fn node<G: Game>(g: &G, state: G::State, incoming: Option<G::Action>) -> Node<G::State, G::Action> {
    let mut pending = if g.terminal_score(&state).is_some() {
        vec![]
    } else {
        g.actions(&state)
    };
    pending.reverse();
    Node {
        state,
        pending,
        children: vec![],
        incoming,
        visits: 0,
        sum: 0.0,
    }
}
/// Returns the most visited root action and its visits. One expansion at most
/// per iteration. Depth includes selection and rollout. Scores use the sign of
/// the game evaluation so exploration is independent of game-specific units.
pub fn search<G: Game>(
    g: &G,
    root: G::State,
    iterations: u32,
    depth: usize,
    mut seed: u64,
) -> Option<(G::Action, u32)>
where
    G::State: Clone,
{
    let mut tree = vec![node(g, root, None)];
    if tree[0].pending.is_empty() || depth == 0 {
        return None;
    }
    for _ in 0..iterations {
        let mut idx = 0;
        let mut path = vec![idx];
        while path.len() <= depth {
            if let Some(action) = tree[idx].pending.pop() {
                let state = g.apply(&tree[idx].state, &action);
                let next = tree.len();
                tree.push(node(g, state, Some(action)));
                tree[idx].children.push(next);
                idx = next;
                path.push(idx);
                break;
            }
            let parent = &tree[idx];
            let sign = if g.is_maximizing(&parent.state) {
                1.0
            } else {
                -1.0
            };
            let score = |i: usize| {
                let n = &tree[i];
                let count = f64::from(n.visits);
                sign * n.sum / count + (2.0 * f64::from(parent.visits).ln() / count).sqrt()
            };
            let Some(&child) = parent
                .children
                .iter()
                .rev()
                .max_by(|&&a, &&b| score(a).total_cmp(&score(b)))
            else {
                break;
            };
            idx = child;
            path.push(idx);
        }
        let mut state = tree[idx].state.clone();
        for _ in path.len()..=depth {
            if g.terminal_score(&state).is_some() {
                break;
            }
            let actions = g.actions(&state);
            if actions.is_empty() {
                break;
            }
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            state = g.apply(&state, &actions[(seed >> 32) as usize % actions.len()]);
        }
        let reward = g
            .terminal_score(&state)
            .unwrap_or_else(|| g.evaluate(&state))
            .signum();
        for i in path {
            tree[i].visits += 1;
            tree[i].sum += f64::from(reward);
        }
    }
    let winner = &tree[*tree[0]
        .children
        .iter()
        .rev()
        .max_by_key(|&&i| tree[i].visits)?];
    Some((winner.incoming.clone()?, winner.visits))
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Duel;
    impl Game for Duel {
        type State = u8;
        type Action = u8;
        fn is_maximizing(&self, s: &u8) -> bool {
            *s == 0
        }
        fn terminal_score(&self, s: &u8) -> Option<i32> {
            match s {
                2 | 3 => Some(1),
                4 => Some(-1),
                _ => None,
            }
        }
        fn actions(&self, s: &u8) -> Vec<u8> {
            match s {
                0 => vec![1, 2],
                1 => vec![3, 4],
                _ => vec![],
            }
        }
        fn apply(&self, _: &u8, a: &u8) -> u8 {
            *a
        }
        fn evaluate(&self, _: &u8) -> i32 {
            0
        }
    }
    #[test]
    fn avoids_cooperative_trap() {
        let result = search(&Duel, 0, 128, 3, 17);
        assert_eq!(result, search(&Duel, 0, 128, 3, 17));
        assert_eq!(result.unwrap().0, 2);
        assert_eq!(search(&Duel, 1, 64, 1, 0).unwrap().0, 4);
        assert_eq!(search(&Duel, 0, 0, 3, 17), None);
        assert_eq!(search(&Duel, 3, 100, 3, 17), None);
    }
}
