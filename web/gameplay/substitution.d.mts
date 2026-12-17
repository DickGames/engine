/** Authoritative player seat substitution and hidden-info legal-choice aggregation. */

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | {readonly [key: string]: Json};

export type SubstitutionSeatDef = {
  readonly id: string;
  readonly owner: string;
};

export type SubstitutionConfig = {
  readonly seats: readonly SubstitutionSeatDef[];
};

export type SubstitutionActor = 'human' | 'bot';

export type SubstitutionSeat = {
  readonly id: string;
  readonly owner: string;
  readonly generation: number;
  readonly actor: SubstitutionActor;
  readonly lastSeq: number;
};

export type SubstitutionCommandInput = {
  readonly seatId: string;
  readonly generation: number;
  readonly seq: number;
  readonly owner?: string;
  readonly actor?: SubstitutionActor;
  readonly type?: string;
  readonly data?: Json;
};

export type SubstitutionAcceptedCommand = {
  readonly seatId: string;
  readonly owner: string | null;
  readonly generation: number;
  readonly seq: number;
  readonly actor: SubstitutionActor;
  readonly type: string | null;
  readonly data: Json | null;
};

export type SubstitutionSubmitRejectReason =
  | 'unknown_seat'
  | 'stale_generation'
  | 'duplicate_seq'
  | 'gap_seq'
  | 'wrong_actor'
  | 'wrong_owner';

export type SubstitutionSubmitOk = {
  readonly ok: true;
  readonly reason: null;
  readonly ack: number;
  readonly command: SubstitutionAcceptedCommand;
  readonly seats: readonly SubstitutionSeat[];
};

export type SubstitutionSubmitRejected = {
  readonly ok: false;
  readonly reason: SubstitutionSubmitRejectReason;
  readonly ack: number | null;
  readonly command: null;
  readonly seats: readonly SubstitutionSeat[];
};

export type SubstitutionSubmitResult = SubstitutionSubmitOk | SubstitutionSubmitRejected;

export type SubstitutionDisconnectInput = {
  readonly seatId: string;
};

export type SubstitutionDisconnectResult = {
  readonly changed: boolean;
  readonly seat: SubstitutionSeat;
  readonly seats: readonly SubstitutionSeat[];
};

export type SubstitutionRejoinInput = {
  readonly seatId: string;
  readonly owner: string;
};

export type SubstitutionRejoinResult = {
  readonly ok: boolean;
  readonly reason: 'wrong_owner' | null;
  readonly seat: SubstitutionSeat;
  readonly seats: readonly SubstitutionSeat[];
};

export type SubstitutionSnapshot = {
  readonly seatOrder: readonly string[];
  readonly seats: readonly SubstitutionSeat[];
};

export type Substitution = {
  seats(): readonly SubstitutionSeat[];
  seat(seatId: string): SubstitutionSeat;
  disconnect(input?: SubstitutionDisconnectInput): SubstitutionDisconnectResult;
  rejoin(input: SubstitutionRejoinInput): SubstitutionRejoinResult;
  submit(command: SubstitutionCommandInput): SubstitutionSubmitResult;
  snapshot(): SubstitutionSnapshot;
  restore(snapshot: SubstitutionSnapshot): SubstitutionSnapshot;
};

export function createSubstitution(config: SubstitutionConfig): Substitution;

export type AggregateLegalChoicesOptions<ProjectedView, State, Choice> = {
  readonly samples: number;
  readonly seed: number;
  readonly enumeratePlausibleStates: (
    projectedView: ProjectedView,
    rng: () => number,
  ) => readonly State[];
  readonly legalChoices: (projectedView: ProjectedView, state: State) => readonly Choice[];
  readonly choiceKey?: (choice: Choice) => string;
};

export type AggregatedChoiceRow<Choice> = {
  readonly key: string;
  readonly count: number;
  readonly choice: Choice;
};

export type AggregateLegalChoicesResult<Choice> = {
  readonly choices: readonly AggregatedChoiceRow<Choice>[];
  readonly samples: number;
  readonly stateCount: number;
};

export function aggregateLegalChoices<ProjectedView, State, Choice>(
  projectedView: ProjectedView,
  options: AggregateLegalChoicesOptions<ProjectedView, State, Choice>,
): AggregateLegalChoicesResult<Choice>;

export default createSubstitution;