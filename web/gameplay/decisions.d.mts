export interface UtilityOption {
  readonly id: string;
  readonly score: number;
  readonly allowed?: boolean;
  readonly reason?: string;
}

export interface EvaluatedUtilityOption {
  readonly id: string;
  readonly score: number;
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface UtilityResult {
  readonly choice: string | null;
  readonly ranked: readonly EvaluatedUtilityOption[];
  readonly excluded: readonly EvaluatedUtilityOption[];
}

export function chooseUtility(options: readonly UtilityOption[]): UtilityResult;

export interface FsmTransition {
  readonly from: string;
  readonly event: string;
  readonly to: string;
}

export interface FsmTransitionResult {
  readonly changed: boolean;
  readonly handled: boolean;
  readonly from: string;
  readonly to: string;
  readonly event: string;
  readonly matched: string | null;
}

export interface FsmSnapshot {
  readonly state: string;
}

export interface Fsm {
  state(): string;
  send(event: string): FsmTransitionResult;
  can(event: string): boolean;
  matches(statePrefix: string): boolean;
  reset(): string;
  snapshot(): FsmSnapshot;
  restore(snapshot: FsmSnapshot): void;
}

export function createFSM(initial: string, transitions: readonly FsmTransition[]): Fsm;

export type TreeStatus = 'running' | 'success' | 'failure';
export type TreeState = 'idle' | TreeStatus;

export interface SequenceNode<TContext = unknown> {
  readonly type: 'sequence';
  readonly id?: string;
  readonly children: readonly TreeNode<TContext>[];
}

export interface SelectorNode<TContext = unknown> {
  readonly type: 'selector';
  readonly id?: string;
  readonly children: readonly TreeNode<TContext>[];
}

export interface ConditionNode<TContext = unknown> {
  readonly type: 'condition';
  readonly id?: string;
  readonly check: (context: TContext) => boolean;
}

export interface ActionNode<TContext = unknown> {
  readonly type: 'action';
  readonly id?: string;
  readonly tick: (context: TContext) => TreeStatus;
  readonly onCancel?: (context: TContext) => void;
  readonly onReset?: (context: TContext) => void;
}

export type TreeNode<TContext = unknown> =
  | SequenceNode<TContext>
  | SelectorNode<TContext>
  | ConditionNode<TContext>
  | ActionNode<TContext>;

export interface TreeCompositeSnapshot {
  readonly type: 'sequence' | 'selector';
  readonly index: number;
  readonly running: boolean;
  readonly children: readonly TreeNodeSnapshot[];
}

export interface TreeLeafSnapshot {
  readonly type: 'condition' | 'action';
  readonly running: boolean;
}

export type TreeNodeSnapshot = TreeCompositeSnapshot | TreeLeafSnapshot;

export interface TreeSnapshot {
  readonly status: TreeState;
  readonly root: TreeNodeSnapshot;
}

export interface BehaviorTree<TContext = unknown> {
  tick(context?: TContext): TreeStatus;
  status(): TreeState;
  reset(context?: TContext): TreeState;
  cancel(context?: TContext): boolean;
  snapshot(): TreeSnapshot;
  restore(snapshot: TreeSnapshot): void;
}

export function createTree<TContext = unknown>(root: TreeNode<TContext>): BehaviorTree<TContext>;
