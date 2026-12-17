//! Deterministic multimodal routing over walk, ferry, and lift edges.

use std::collections::{BTreeMap, BTreeSet};

/// Directed travel link between two named places.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Edge {
    pub from: String,
    pub to: String,
    /// `"walk"`, `"ferry"`, or `"lift"`.
    pub mode: String,
    /// Non-negative traversal cost contributed by this edge.
    pub cost: u32,
    /// Maximum party size that may use this edge.
    pub seats: u32,
    /// When `false`, the edge is unavailable.
    pub open: bool,
}

fn usable(edge: &Edge, group_size: u32) -> bool {
    edge.open && edge.seats >= group_size && matches!(edge.mode.as_str(), "walk" | "ferry" | "lift")
}

/// Lowest-cost route from `from` to `to` for a party of `group_size`.
///
/// Only open edges with mode `walk`, `ferry`, or `lift` and `seats >= group_size`
/// are considered. Equal total costs keep the lexicographically smallest sequence
/// of input edge indices (stable ties). Returns `None` when no route exists.
/// When `from == to`, returns an empty path.
pub fn route(from: &str, to: &str, group_size: u32, edges: &[Edge]) -> Option<Vec<Edge>> {
    if from == to {
        return Some(Vec::new());
    }

    // best[node] = (total_cost, edge_indices along the path)
    let mut best: BTreeMap<String, (u32, Vec<usize>)> = BTreeMap::new();
    best.insert(from.to_owned(), (0, Vec::new()));
    let mut settled = BTreeSet::new();

    loop {
        let next = best
            .iter()
            .filter(|(node, _)| !settled.contains(*node))
            .min_by(|(_, a), (_, b)| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)))
            .map(|(node, state)| (node.clone(), state.clone()));

        let (node, (cost, path)) = next?;

        if node == to {
            return Some(path.into_iter().map(|i| edges[i].clone()).collect());
        }
        settled.insert(node.clone());

        for (index, edge) in edges.iter().enumerate() {
            if edge.from != node || !usable(edge, group_size) {
                continue;
            }
            let Some(new_cost) = cost.checked_add(edge.cost) else {
                continue;
            };
            let mut new_path = path.clone();
            new_path.push(index);
            let replace = match best.get(&edge.to) {
                None => true,
                Some((prev_cost, prev_path)) => {
                    new_cost < *prev_cost || (new_cost == *prev_cost && new_path < *prev_path)
                }
            };
            if replace {
                best.insert(edge.to.clone(), (new_cost, new_path));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edge(from: &str, to: &str, mode: &str, cost: u32, seats: u32, open: bool) -> Edge {
        Edge {
            from: from.into(),
            to: to.into(),
            mode: mode.into(),
            cost,
            seats,
            open,
        }
    }

    fn modes(path: &[Edge]) -> Vec<&str> {
        path.iter().map(|e| e.mode.as_str()).collect()
    }

    fn hops(path: &[Edge]) -> Vec<(&str, &str)> {
        path.iter()
            .map(|e| (e.from.as_str(), e.to.as_str()))
            .collect()
    }

    #[test]
    fn empty_path_when_already_there() {
        assert_eq!(route("dock", "dock", 1, &[]), Some(vec![]));
    }

    #[test]
    fn none_when_disconnected_or_no_edges() {
        assert_eq!(route("a", "b", 1, &[]), None);
        let edges = [edge("a", "c", "walk", 1, 1, true)];
        assert_eq!(route("a", "b", 1, &edges), None);
    }

    #[test]
    fn multimodal_lowest_cost_walk_ferry_lift() {
        let edges = [
            edge("shore", "dock", "walk", 4, 8, true),
            edge("shore", "pier", "ferry", 2, 8, true),
            edge("pier", "dock", "lift", 1, 8, true),
            edge("shore", "dock", "walk", 10, 8, true),
        ];
        let path = route("shore", "dock", 2, &edges).unwrap();
        assert_eq!(modes(&path), ["ferry", "lift"]);
        assert_eq!(hops(&path), [("shore", "pier"), ("pier", "dock")]);
        assert_eq!(path.iter().map(|e| e.cost).sum::<u32>(), 3);
    }

    #[test]
    fn skips_closed_edges_and_insufficient_seats() {
        let edges = [
            edge("a", "b", "ferry", 1, 4, false),
            edge("a", "b", "walk", 2, 1, true),
            edge("a", "b", "lift", 3, 8, true),
        ];
        // Closed ferry + walk seats=1: party of 2 has no path.
        assert_eq!(
            route(
                "a",
                "b",
                2,
                &[
                    edge("a", "b", "ferry", 1, 4, false),
                    edge("a", "b", "walk", 2, 1, true),
                ]
            ),
            None
        );
        // Party of 1: walk (cost 2) beats lift (cost 3).
        assert_eq!(modes(&route("a", "b", 1, &edges).unwrap()), ["walk"]);
        // Party of 3: only lift has capacity.
        assert_eq!(modes(&route("a", "b", 3, &edges).unwrap()), ["lift"]);
    }

    #[test]
    fn ignores_unknown_modes() {
        let edges = [
            edge("a", "b", "train", 1, 8, true),
            edge("a", "b", "fly", 1, 8, true),
        ];
        assert_eq!(route("a", "b", 1, &edges), None);
    }

    #[test]
    fn stable_equal_cost_prefers_earlier_edge_indices() {
        let edges = [
            edge("a", "x", "walk", 5, 1, true),
            edge("x", "b", "walk", 5, 1, true),
            edge("a", "y", "ferry", 5, 1, true),
            edge("y", "b", "lift", 5, 1, true),
        ];
        let first = route("a", "b", 1, &edges).unwrap();
        assert_eq!(hops(&first), [("a", "x"), ("x", "b")]);

        let reordered = [
            edge("a", "y", "ferry", 5, 1, true),
            edge("y", "b", "lift", 5, 1, true),
            edge("a", "x", "walk", 5, 1, true),
            edge("x", "b", "walk", 5, 1, true),
        ];
        let second = route("a", "b", 1, &reordered).unwrap();
        assert_eq!(hops(&second), [("a", "y"), ("y", "b")]);
        assert_eq!(route("a", "b", 1, &edges), route("a", "b", 1, &edges));
    }

    #[test]
    fn rejects_overflowing_cost_accumulation() {
        let edges = [
            edge("a", "b", "walk", u32::MAX, 1, true),
            edge("b", "c", "walk", 1, 1, true),
        ];
        assert_eq!(route("a", "c", 1, &edges), None);
        assert_eq!(hops(&route("a", "b", 1, &edges).unwrap()), [("a", "b")]);
    }
}
