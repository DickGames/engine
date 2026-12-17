/** Pure action plan interpreter for deterministic gameplay scheduling. */

export type ActionEventType = 'start' | 'finish' | 'cancel';

export type ActionEvent = {
  actor: string;
  action: string;
  type: ActionEventType;
  tick: number;
};

export type Plan =
  | {readonly action: string; readonly ticks: number; readonly locks?: readonly string[]}
  | {readonly sequence: readonly Plan[]}
  | {readonly parallel: readonly Plan[]};

export type ActionSnapshot = {
  version: 1;
  tick: number;
  locks: Record<string, string>;
  actors: Record<string, unknown>;
  plans: Record<string, Plan>;
};

export type ExplainLeaf = {
  action: string;
  state: 'running' | 'waiting';
  ticksLeft: number | null;
  locks: string[];
};

export type ActionExplain = {
  actor: string;
  status: 'idle' | 'running' | 'waiting';
  leaves: ExplainLeaf[];
};

export type Actions = {
  start(actor: string, plan: Plan): void;
  tick(ticks?: number): ActionEvent[];
  cancel(actor: string): ActionEvent[];
  snapshot(): ActionSnapshot;
  restore(snapshot: ActionSnapshot): void;
  preview(actor: string, plan: Plan, ticks: number): ActionEvent[];
  explain(actor: string): ActionExplain;
};

export function createActions(): Actions;

export default createActions;