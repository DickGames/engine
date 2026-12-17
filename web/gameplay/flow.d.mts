/** Pure deterministic control flow for Mauri 2D + 3D. */

export type FlowStatus =
  | 'ready'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'interrupted'
  | 'budget';

export type FlowActionNode = {
  readonly type: 'action';
  readonly id: string;
};

export type FlowWaitNode = {
  readonly type: 'wait';
  readonly until: string;
  readonly timeout: number;
};

export type FlowSequenceNode = {
  readonly type: 'sequence';
  readonly steps: readonly FlowNode[];
};

export type FlowBranchNode = {
  readonly type: 'branch';
  readonly when: string;
  readonly then: FlowNode;
  readonly else?: FlowNode;
};

export type FlowLoopNode = {
  readonly type: 'loop';
  readonly while: string;
  readonly body: FlowNode;
  readonly max: number;
};

export type FlowNode =
  | FlowActionNode
  | FlowWaitNode
  | FlowSequenceNode
  | FlowBranchNode
  | FlowLoopNode;

/** Root program may carry an optional step budget (default 64). */
export type FlowProgram = FlowNode & {
  readonly budget?: number;
};

export type FlowFacts = {
  readonly [key: string]: boolean;
};

export type FlowSnapshot = {
  readonly status: FlowStatus;
  readonly ip: number;
  readonly steps: number;
  readonly waitLeft: number | null;
  readonly waitUntil: string | null;
  readonly loops: Readonly<Record<string, number>>;
  readonly reason: string | null;
};

export type FlowResult = {
  readonly status: FlowStatus;
  readonly snapshot: FlowSnapshot;
  readonly actions: readonly string[];
};

export function interrupt(snapshot: FlowSnapshot): FlowSnapshot;

export function advance(
  program: FlowProgram,
  snapshot: FlowSnapshot | null | undefined,
  facts: FlowFacts,
): FlowResult;

export default advance;
