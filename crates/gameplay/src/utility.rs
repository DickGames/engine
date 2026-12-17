//! Deterministic decision utilities: score-based option selection and bounded
//! minimax alpha-beta search.

use std::fmt;

/// Selects the enabled option with the highest score.
///
/// Each tuple in `options` has the form `(id, score, enabled)`. Disabled options
/// (`enabled == false`) are ignored. Ties on `score` are broken by choosing the
/// lexicographically smallest `id`. Returns `None` when no option is enabled.
pub fn choose(options: &[(&str, i32, bool)]) -> Option<String> {
    let mut best: Option<(&str, i32)> = None;

    for &(id, score, enabled) in options {
        if !enabled {
            continue;
        }
        let replace = match best {
            None => true,
            Some((best_id, best_score)) => {
                score > best_score || (score == best_score && id < best_id)
            }
        };
        if replace {
            best = Some((id, score));
        }
    }

    best.map(|(id, _)| id.to_owned())
}

/// Deterministic two-player game interface for minimax alpha-beta search.
pub trait Game {
    /// Game position representation.
    type State;
    /// Move or decision taken from a state.
    type Action: Clone;

    /// Returns `true` when the maximizing player is to move in `state`.
    fn is_maximizing(&self, state: &Self::State) -> bool;

    /// Returns `Some(score)` when `state` is terminal, or `None` otherwise.
    ///
    /// Scores are expressed from the maximizing player's perspective.
    fn terminal_score(&self, state: &Self::State) -> Option<i32>;

    /// Heuristic evaluation of `state` from the maximizing player's perspective.
    fn evaluate(&self, state: &Self::State) -> i32;

    /// Returns legal actions from `state` in a deterministic order.
    ///
    /// When multiple actions achieve the same optimal score, the earliest
    /// action returned here is chosen.
    fn actions(&self, state: &Self::State) -> Vec<Self::Action>;

    /// Returns the successor state produced by applying `action` to `state`.
    fn apply(&self, state: &Self::State, action: &Self::Action) -> Self::State;
}

/// Depth and node-budget bounds for [`minimax_search`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SearchConfig {
    /// Maximum search depth in plies (`0` evaluates the root state only).
    pub max_depth: usize,
    /// Maximum number of game-tree nodes to visit (must be at least `1`).
    pub max_nodes: usize,
}

impl SearchConfig {
    /// Creates a validated search configuration.
    ///
    /// Returns [`SearchError::ZeroNodeBudget`] when `max_nodes == 0`.
    pub fn new(max_depth: usize, max_nodes: usize) -> Result<Self, SearchError> {
        if max_nodes == 0 {
            return Err(SearchError::ZeroNodeBudget);
        }
        Ok(Self {
            max_depth,
            max_nodes,
        })
    }
}

/// Errors returned when validating or running [`minimax_search`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchError {
    /// `max_nodes` was `0`, so not even the root node could be evaluated.
    ZeroNodeBudget,
}

impl fmt::Display for SearchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroNodeBudget => f.write_str("search node budget must be at least 1"),
        }
    }
}

impl std::error::Error for SearchError {}

/// Outcome of a bounded minimax alpha-beta search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult<A> {
    /// Chosen root action, or `None` when the root is terminal, has no legal
    /// actions, `max_depth == 0`, or the node budget only covers the root.
    pub best_action: Option<A>,
    /// Minimax or heuristic score from the maximizing player's perspective.
    pub score: i32,
    /// Total number of game-tree nodes visited, including the root.
    pub nodes_visited: usize,
    /// `true` if exploration stopped early because `max_nodes` was reached.
    pub budget_exhausted: bool,
}

/// Searches `game` from `root` using deterministic minimax with alpha-beta pruning.
///
/// Visits at most `config.max_nodes` nodes and expands at most `config.max_depth`
/// plies below `root`. Returns [`SearchError::ZeroNodeBudget`] if `config.max_nodes == 0`.
pub fn minimax_search<G: Game>(
    game: &G,
    root: &G::State,
    config: SearchConfig,
) -> Result<SearchResult<G::Action>, SearchError> {
    if config.max_nodes == 0 {
        return Err(SearchError::ZeroNodeBudget);
    }

    let mut runner = SearchRunner {
        game,
        max_nodes: config.max_nodes,
        nodes_visited: 0,
        budget_exhausted: false,
    };

    let (best_action, score) = runner
        .search_node(root, config.max_depth, i32::MIN, i32::MAX, true)
        .unwrap_or_else(|| (None, game.evaluate(root)));

    Ok(SearchResult {
        best_action,
        score,
        nodes_visited: runner.nodes_visited,
        budget_exhausted: runner.budget_exhausted,
    })
}

struct SearchRunner<'a, G: Game> {
    game: &'a G,
    max_nodes: usize,
    nodes_visited: usize,
    budget_exhausted: bool,
}

impl<G: Game> SearchRunner<'_, G> {
    fn search_node(
        &mut self,
        state: &G::State,
        depth: usize,
        mut alpha: i32,
        mut beta: i32,
        track_action: bool,
    ) -> Option<(Option<G::Action>, i32)> {
        if self.nodes_visited >= self.max_nodes {
            self.budget_exhausted = true;
            return None;
        }
        self.nodes_visited += 1;

        if let Some(score) = self.game.terminal_score(state) {
            return Some((None, score));
        }
        if depth == 0 {
            return Some((None, self.game.evaluate(state)));
        }

        let actions = self.game.actions(state);
        if actions.is_empty() {
            return Some((None, self.game.evaluate(state)));
        }

        let maximizing = self.game.is_maximizing(state);
        let mut best: Option<(i32, Option<G::Action>)> = None;

        for action in &actions {
            let next = self.game.apply(state, action);
            let score = match self.search_node(&next, depth - 1, alpha, beta, false) {
                Some((_, score)) => score,
                None => break,
            };
            // Do not let a budget-truncated branch overwrite a completed sibling.
            if self.budget_exhausted && best.is_some() {
                break;
            }
            let replace = match &best {
                None => true,
                Some((prev, _)) => {
                    if maximizing {
                        score > *prev
                    } else {
                        score < *prev
                    }
                }
            };
            if replace {
                let chosen = if track_action {
                    Some(action.clone())
                } else {
                    None
                };
                best = Some((score, chosen));
            }
            if self.budget_exhausted {
                break;
            }
            if maximizing {
                alpha = alpha.max(score);
            } else {
                beta = beta.min(score);
            }
            if alpha >= beta {
                break;
            }
        }

        Some(match best {
            Some((score, action)) => (action, score),
            None => (None, self.game.evaluate(state)),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two-player subtraction game: players alternately take 1 or 2 stones.
    /// The player who takes the last stone wins (`+100` for max, `-100` for min).
    struct TakeStones;

    #[derive(Clone, Copy)]
    struct StonesState {
        stones: u8,
        maximizing: bool,
    }

    impl Game for TakeStones {
        type State = StonesState;
        type Action = u8;

        fn is_maximizing(&self, state: &Self::State) -> bool {
            state.maximizing
        }

        fn terminal_score(&self, state: &Self::State) -> Option<i32> {
            if state.stones == 0 {
                Some(if state.maximizing { -100 } else { 100 })
            } else {
                None
            }
        }

        fn evaluate(&self, state: &Self::State) -> i32 {
            if state.stones % 3 == 0 {
                if state.maximizing {
                    -10
                } else {
                    10
                }
            } else if state.maximizing {
                10
            } else {
                -10
            }
        }

        fn actions(&self, state: &Self::State) -> Vec<Self::Action> {
            let mut out = Vec::new();
            if state.stones >= 1 {
                out.push(1);
            }
            if state.stones >= 2 {
                out.push(2);
            }
            out
        }

        fn apply(&self, state: &Self::State, action: &Self::Action) -> Self::State {
            StonesState {
                stones: state.stones - action,
                maximizing: !state.maximizing,
            }
        }
    }

    struct TreeNode {
        maximizing: bool,
        terminal: Option<i32>,
        heuristic: i32,
        edges: Vec<(u8, usize)>,
    }

    struct StaticTree {
        nodes: Vec<TreeNode>,
    }

    impl Game for StaticTree {
        type State = usize;
        type Action = u8;

        fn is_maximizing(&self, state: &Self::State) -> bool {
            self.nodes[*state].maximizing
        }

        fn terminal_score(&self, state: &Self::State) -> Option<i32> {
            self.nodes[*state].terminal
        }

        fn evaluate(&self, state: &Self::State) -> i32 {
            self.nodes[*state].heuristic
        }

        fn actions(&self, state: &Self::State) -> Vec<Self::Action> {
            self.nodes[*state]
                .edges
                .iter()
                .map(|(action, _)| *action)
                .collect()
        }

        fn apply(&self, state: &Self::State, action: &Self::Action) -> Self::State {
            self.nodes[*state]
                .edges
                .iter()
                .find(|(candidate, _)| candidate == action)
                .map(|(_, next)| *next)
                .expect("valid edge action")
        }
    }

    fn pruning_fixture() -> StaticTree {
        // Root(0, max) -> [1 (min), 2 (min)]
        // 1(min) -> [3 (10), 4 (20)] => value 10, alpha becomes 10
        // 2(min) -> [5 (5), 6 (100)] => 5 <= alpha(10), so node 6 is pruned
        StaticTree {
            nodes: vec![
                TreeNode {
                    maximizing: true,
                    terminal: None,
                    heuristic: 0,
                    edges: vec![(1, 1), (2, 2)],
                },
                TreeNode {
                    maximizing: false,
                    terminal: None,
                    heuristic: -50,
                    edges: vec![(3, 3), (4, 4)],
                },
                TreeNode {
                    maximizing: false,
                    terminal: None,
                    heuristic: 999,
                    edges: vec![(5, 5), (6, 6)],
                },
                TreeNode {
                    maximizing: true,
                    terminal: Some(10),
                    heuristic: 10,
                    edges: vec![],
                },
                TreeNode {
                    maximizing: true,
                    terminal: Some(20),
                    heuristic: 20,
                    edges: vec![],
                },
                TreeNode {
                    maximizing: true,
                    terminal: Some(5),
                    heuristic: 5,
                    edges: vec![],
                },
                TreeNode {
                    maximizing: true,
                    terminal: Some(100),
                    heuristic: 100,
                    edges: vec![],
                },
            ],
        }
    }

    #[test]
    fn choose_selects_highest_enabled_with_lexicographic_tie_break() {
        let options = [
            ("blocked", 1000, false),
            ("zeta", 10, true),
            ("alpha", 10, true),
            ("beta", 10, true),
            ("low", i32::MIN, true),
        ];
        assert_eq!(choose(&options), Some(String::from("alpha")));

        let reordered = [
            ("low", i32::MIN, true),
            ("beta", 10, true),
            ("blocked", 1000, false),
            ("alpha", 10, true),
            ("zeta", 10, true),
        ];
        assert_eq!(choose(&reordered), Some(String::from("alpha")));

        let negative_only = [
            ("neg_b", -5, true),
            ("neg_a", -5, true),
            ("worse", -20, true),
        ];
        assert_eq!(choose(&negative_only), Some(String::from("neg_a")));
    }

    #[test]
    fn choose_returns_none_when_empty_or_all_disabled() {
        assert_eq!(choose(&[]), None);
        assert_eq!(choose(&[("a", 5, false), ("b", 10, false)]), None);
    }

    #[test]
    fn search_rejects_zero_node_budget() {
        assert_eq!(SearchConfig::new(3, 0), Err(SearchError::ZeroNodeBudget));
        let err = minimax_search(
            &TakeStones,
            &StonesState {
                stones: 2,
                maximizing: true,
            },
            SearchConfig {
                max_depth: 3,
                max_nodes: 0,
            },
        )
        .unwrap_err();
        assert_eq!(err, SearchError::ZeroNodeBudget);
        assert!(!err.to_string().is_empty());
    }

    #[test]
    fn search_handles_terminal_depth_zero_and_no_actions() {
        let terminal = minimax_search(
            &TakeStones,
            &StonesState {
                stones: 0,
                maximizing: false,
            },
            SearchConfig::new(4, 100).unwrap(),
        )
        .unwrap();
        assert_eq!(
            terminal,
            SearchResult {
                best_action: None,
                score: 100,
                nodes_visited: 1,
                budget_exhausted: false,
            }
        );

        let depth_zero = minimax_search(
            &TakeStones,
            &StonesState {
                stones: 4,
                maximizing: true,
            },
            SearchConfig::new(0, 100).unwrap(),
        )
        .unwrap();
        assert_eq!(
            depth_zero,
            SearchResult {
                best_action: None,
                score: 10,
                nodes_visited: 1,
                budget_exhausted: false,
            }
        );

        let dead_end = StaticTree {
            nodes: vec![TreeNode {
                maximizing: true,
                terminal: None,
                heuristic: -7,
                edges: vec![],
            }],
        };
        let no_moves = minimax_search(&dead_end, &0, SearchConfig::new(3, 10).unwrap()).unwrap();
        assert_eq!(
            no_moves,
            SearchResult {
                best_action: None,
                score: -7,
                nodes_visited: 1,
                budget_exhausted: false,
            }
        );
    }

    #[test]
    fn search_finds_forced_win_and_is_deterministic() {
        let config = SearchConfig::new(6, 500).unwrap();
        let start = StonesState {
            stones: 4,
            maximizing: true,
        };
        let first = minimax_search(&TakeStones, &start, config).unwrap();
        let second = minimax_search(&TakeStones, &start, config).unwrap();
        assert_eq!(first, second);
        assert_eq!(first.best_action, Some(1));
        assert_eq!(first.score, 100);
        assert!(!first.budget_exhausted);

        let losing = minimax_search(
            &TakeStones,
            &StonesState {
                stones: 3,
                maximizing: true,
            },
            config,
        )
        .unwrap();
        assert_eq!(losing.best_action, Some(1));
        assert_eq!(losing.score, -100);
        assert!(!losing.budget_exhausted);
    }

    #[test]
    fn search_alpha_beta_pruning_matches_exact_node_count() {
        let tree = pruning_fixture();
        let result = minimax_search(&tree, &0, SearchConfig::new(4, 100).unwrap()).unwrap();
        assert_eq!(
            result,
            SearchResult {
                best_action: Some(1),
                score: 10,
                nodes_visited: 6,
                budget_exhausted: false,
            }
        );
    }

    #[test]
    fn search_respects_node_budget_and_keeps_completed_best() {
        let tree = pruning_fixture();

        let root_only = minimax_search(&tree, &0, SearchConfig::new(4, 1).unwrap()).unwrap();
        assert_eq!(
            root_only,
            SearchResult {
                best_action: None,
                score: 0,
                nodes_visited: 1,
                budget_exhausted: true,
            }
        );

        let four_nodes = minimax_search(&tree, &0, SearchConfig::new(4, 4).unwrap()).unwrap();
        assert_eq!(
            four_nodes,
            SearchResult {
                best_action: Some(1),
                score: 10,
                nodes_visited: 4,
                budget_exhausted: true,
            }
        );

        // Node 2 has heuristic 999, but budget runs out inside branch 2 before
        // exploring its children; proven branch 1 must still win.
        let five_nodes = minimax_search(&tree, &0, SearchConfig::new(4, 5).unwrap()).unwrap();
        assert_eq!(
            five_nodes,
            SearchResult {
                best_action: Some(1),
                score: 10,
                nodes_visited: 5,
                budget_exhausted: true,
            }
        );
    }

    #[test]
    fn search_handles_extreme_i32_bounds_without_overflow() {
        let tree = StaticTree {
            nodes: vec![
                TreeNode {
                    maximizing: true,
                    terminal: None,
                    heuristic: 0,
                    edges: vec![(1, 1), (2, 2)],
                },
                TreeNode {
                    maximizing: false,
                    terminal: None,
                    heuristic: 0,
                    edges: vec![(3, 3), (4, 4)],
                },
                TreeNode {
                    maximizing: false,
                    terminal: Some(i32::MAX),
                    heuristic: i32::MAX,
                    edges: vec![],
                },
                TreeNode {
                    maximizing: true,
                    terminal: Some(i32::MIN),
                    heuristic: i32::MIN,
                    edges: vec![],
                },
                TreeNode {
                    maximizing: true,
                    terminal: Some(42),
                    heuristic: 42,
                    edges: vec![],
                },
            ],
        };

        let result = minimax_search(&tree, &0, SearchConfig::new(3, 20).unwrap()).unwrap();
        assert_eq!(
            result,
            SearchResult {
                best_action: Some(2),
                score: i32::MAX,
                nodes_visited: 4,
                budget_exhausted: false,
            }
        );
    }
}
