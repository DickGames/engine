/** Pure deterministic alpha-beta + seeded UCT for Mauri gameplay. */

export type SearchHooks<State, Move> = {
  moves: (state: State) => readonly Move[];
  play: (state: State, move: Move) => State;
  evaluate: (state: State) => number;
};

export type AlphaBetaOptions<State, Move> = SearchHooks<State, Move> & {
  depth: number;
  maxNodes?: number;
};

export type AlphaBetaResult<Move> = {
  move: Move | null;
  score: number;
  nodes: number;
  complete: boolean;
};

export type MonteCarloOptions<State, Move> = SearchHooks<State, Move> & {
  iterations: number;
  seed: number;
  depth: number;
};

export type MonteCarloResult<Move> = {
  move: Move | null;
  score: number;
  nodes: number;
  iterations: number;
  complete: boolean;
};

export function alphaBeta<State, Move>(
  state: State,
  options: AlphaBetaOptions<State, Move>,
): AlphaBetaResult<Move>;

export function monteCarlo<State, Move>(
  state: State,
  options: MonteCarloOptions<State, Move>,
): MonteCarloResult<Move>;

declare const search: {
  alphaBeta: typeof alphaBeta;
  monteCarlo: typeof monteCarlo;
};

export default search;