/** Multi-actor cooperation with join gate, resource holds, and balance costs. */

export type CooperationBalances = {readonly [key: string]: number};

export type CooperationCosts = {readonly [key: string]: number};

export type CooperationBeginInput = {
  readonly id: string;
  readonly actors: readonly string[];
  readonly resources?: readonly string[];
  readonly ticks: number;
  readonly costs?: CooperationCosts;
};

export type CooperationEventBegin = {
  readonly type: 'begin';
  readonly id: string;
  readonly tick: number;
  readonly actors: readonly string[];
  readonly resources: readonly string[];
  readonly ticks: number;
  readonly costs: CooperationCosts;
};

export type CooperationEventJoin = {
  readonly type: 'join';
  readonly id: string;
  readonly actor: string;
  readonly tick: number;
};

export type CooperationEventLaunch = {
  readonly type: 'launch';
  readonly id: string;
  readonly tick: number;
};

export type CooperationEventComplete = {
  readonly type: 'complete';
  readonly id: string;
  readonly tick: number;
};

export type CooperationEventCancel = {
  readonly type: 'cancel';
  readonly id: string;
  readonly tick: number;
};

export type CooperationEvent =
  | CooperationEventBegin
  | CooperationEventJoin
  | CooperationEventLaunch
  | CooperationEventComplete
  | CooperationEventCancel;

export type CooperationSessionStatus = 'pending' | 'running';

export type CooperationSessionSnapshot = {
  readonly id: string;
  readonly actors: readonly string[];
  readonly joined: readonly string[];
  readonly resources: readonly string[];
  readonly costs: CooperationCosts;
  readonly ticks: number;
  readonly remaining: number | null;
  readonly status: CooperationSessionStatus;
};

export type CooperationSnapshot = {
  readonly version: 1;
  readonly tick: number;
  readonly balances: CooperationBalances;
  readonly sessions: readonly CooperationSessionSnapshot[];
};

export type Cooperation = {
  begin(input: CooperationBeginInput): CooperationEventBegin;
  join(id: string, actor: string): CooperationEvent[];
  advance(ticks: number): CooperationEvent[];
  cancel(id: string): CooperationEvent[];
  snapshot(): CooperationSnapshot;
  restore(snapshot: CooperationSnapshot): CooperationSnapshot;
  preview(ticks: number): CooperationEvent[];
};

export function createCooperation(initialBalances: CooperationBalances): Cooperation;

export default createCooperation;

type EffectParticipant = {snapshot():unknown,restore(snapshot:never):unknown}
export function commitEffects<Result>(participants:readonly EffectParticipant[], change:()=>Result & (Result extends PromiseLike<unknown> ? never : unknown)):Result
