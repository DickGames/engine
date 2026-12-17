/** Pure GOAP planner and HTN task expansion for Mauri 2D/3D gameplay. */

export type PlannerFacts = { readonly [fact: string]: boolean };

export type PlannerAction = {
  id: string;
  requires?: PlannerFacts;
  effects: PlannerFacts;
  cost?: number;
  risk?: number;
};

export type PlanOptions = {
  maxNodes?: number;
};

export type PlanStatus = 'found' | 'unreachable' | 'budget';

export type PlanResult = {
  status: PlanStatus;
  steps: string[];
  cost: number | null;
  visited: number;
};

export type HtnMethod = {
  task: string;
  requires?: PlannerFacts;
  steps: string[];
};

export type ExpandStatus = 'ok' | 'blocked' | 'cycle';

export type ExpandResult = {
  status: ExpandStatus;
  steps: string[];
  trace: string[];
};

export function planGoal(
  initial: PlannerFacts,
  goal: PlannerFacts,
  actions: readonly PlannerAction[],
  options?: PlanOptions,
): PlanResult;

export function expandTasks(
  tasks: readonly string[],
  methods: readonly HtnMethod[],
  facts: PlannerFacts,
): ExpandResult;

declare const planner: {
  planGoal: typeof planGoal;
  expandTasks: typeof expandTasks;
};

export default planner;
