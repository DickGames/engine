export type MindJson =
  | null
  | boolean
  | number
  | string
  | readonly MindJson[]
  | { readonly [key: string]: MindJson };

export type MindContext = { readonly [key: string]: MindJson };

export interface MindFsmTransition {
  readonly from: string;
  readonly event: string;
  readonly to: string;
}

export interface MindFsmConfig {
  readonly initial: string;
  readonly transitions: readonly MindFsmTransition[];
  readonly state?: string;
}

export interface MindFsmSendResult {
  readonly changed: boolean;
  readonly handled: boolean;
  readonly from: string;
  readonly to: string;
  readonly event: string;
  readonly matched: string | null;
}

export interface MindTreeLeafSnapshot {
  readonly type: 'condition' | 'action';
  readonly running: boolean;
}

export interface MindTreeCompositeSnapshot {
  readonly type: 'sequence' | 'selector';
  readonly index: number;
  readonly running: boolean;
  readonly children: readonly MindTreeNodeSnapshot[];
}

export type MindTreeNodeSnapshot = MindTreeLeafSnapshot | MindTreeCompositeSnapshot;

export interface MindTreeSnapshot {
  readonly status: 'idle' | 'running' | 'success' | 'failure';
  readonly root: MindTreeNodeSnapshot;
}

export interface MindUtilityOption {
  readonly id: string;
  readonly score: number;
  readonly allowed?: boolean;
  readonly reason?: string;
}

export interface MindEvaluatedUtilityOption {
  readonly id: string;
  readonly score: number;
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface MindUtilityResult {
  readonly choice: string | null;
  readonly ranked: readonly MindEvaluatedUtilityOption[];
  readonly excluded: readonly MindEvaluatedUtilityOption[];
}

export interface MindStackFrame {
  readonly label: string;
  readonly context?: MindContext;
  readonly fsm?: { readonly state: string };
  readonly tree?: MindTreeSnapshot | null;
}

export interface MindInterruptFrame {
  readonly label: string;
  readonly context?: MindContext;
  readonly fsm?: { readonly state: string };
  readonly tree?: MindTreeSnapshot | null;
}

export interface MindCheckpoint {
  readonly tick: number;
  readonly context: MindContext;
  readonly fsm?: { readonly state: string };
  readonly tree?: MindTreeSnapshot | null;
}

export interface MindHistoryEntry {
  readonly tick: number;
  readonly actor: string;
  readonly kind: string;
  readonly summary: string;
  readonly detail: MindJson;
}

export interface MindSnapshot {
  readonly version: number;
  readonly id: string;
  readonly tick: number;
  readonly historyLimit: number;
  readonly context: MindContext;
  readonly fsm: (MindFsmConfig & { readonly state: string }) | null;
  readonly tree: MindTreeSnapshot | null;
  readonly checkpoints: { readonly [name: string]: MindCheckpoint };
  readonly stack: readonly MindStackFrame[];
  readonly history: readonly MindHistoryEntry[];
}

export interface MindExplainQuery {
  readonly limit?: number;
  readonly kind?: string;
}

export interface MindSpec {
  readonly id: string;
  readonly context?: MindContext;
  readonly historyLimit?: number;
  readonly tick?: number;
  readonly fsm?: MindFsmConfig;
  readonly tree?: MindTreeSnapshot | null;
  readonly checkpoints?: { readonly [name: string]: MindCheckpoint };
  readonly stack?: readonly MindStackFrame[];
  readonly history?: readonly MindHistoryEntry[];
}

export interface Mind {
  id(): string;
  context(): MindContext;
  patchContext(partial: MindContext): MindContext;
  tick(): number;
  fsmState(): string | null;
  send(event: string): MindFsmSendResult;
  setTree(snapshot: MindTreeSnapshot | null): MindTreeSnapshot | null;
  tree(): MindTreeSnapshot | null;
  decide(options: readonly MindUtilityOption[]): MindUtilityResult;
  checkpoint(name: string): MindCheckpoint;
  restoreCheckpoint(name: string): MindCheckpoint;
  interrupt(frame: MindInterruptFrame): number;
  resume(): number;
  interruptDepth(): number;
  explain(query?: MindExplainQuery): readonly MindHistoryEntry[];
  snapshot(): MindSnapshot;
  restore(snapshot: MindSnapshot): MindSnapshot;
}

export function createMind(spec: MindSpec): Mind;

export interface MindBoardSnapshot {
  readonly version: number;
  readonly historyLimit: number;
  readonly actors: { readonly [actorId: string]: MindSnapshot };
}

export interface MindBoardExplainQuery extends MindExplainQuery {
  readonly actors?: readonly string[];
}

export interface MindBoardOptions {
  readonly historyLimit?: number;
}

export interface MindBoard {
  register(spec: MindSpec): Mind;
  get(actorId: string): Mind;
  explain(query?: MindBoardExplainQuery): readonly MindHistoryEntry[];
  snapshot(): MindBoardSnapshot;
  restore(snapshot: MindBoardSnapshot): MindBoardSnapshot;
  ids(): readonly string[];
}

export function createMindBoard(spec?: MindBoardOptions): MindBoard;

declare const _default: typeof createMind;
export default _default;