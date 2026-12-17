/** Timed modifiers + optional derived formulas for Mauri gameplay stats. */

export type StatOp = 'add' | 'multiply' | 'set';

export type StatModifierInput = {
  id: string;
  stat: string;
  amount: number;
  op: StatOp;
  priority?: number;
  duration?: number;
  source?: string;
};

export type StatFormula = {
  base: number;
  terms: Record<string, number>;
  min?: number;
  max?: number;
};

export type StatExplainTerm = {
  stat: string;
  weight: number;
  value: number;
  contribution: number;
};

export type StatExplainModifier = {
  id: string;
  op: StatOp;
  amount: number;
  priority: number;
  source?: string;
  duration?: number;
};

export type StatExplanation = {
  stat: string;
  kind: 'base' | 'derived';
  base: number;
  value: number;
  terms?: StatExplainTerm[];
  modifiers: StatExplainModifier[];
  min?: number;
  max?: number;
};

export type StatsSnapshotModifier = {
  id: string;
  stat: string;
  amount: number;
  op: StatOp;
  priority: number;
  expires?: number;
  duration?: number;
  source?: string;
};

export type StatsSnapshot = {
  time: number;
  modifiers: StatsSnapshotModifier[];
};

export type Stats = {
  value(stat: string): number;
  add(mod: StatModifierInput): void;
  remove(id: string): boolean;
  tick(n?: number): void;
  explain(stat: string): StatExplanation;
  snapshot(): StatsSnapshot;
  restore(snapshot: StatsSnapshot): void;
};

export function createStats(
  base: Record<string, number>,
  formulas?: Record<string, StatFormula>,
): Stats;

export default createStats;
