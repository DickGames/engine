/** Confidence-based shareable NPC knowledge for Mauri 2D/3D. */

export type BeliefPosition2 = readonly [number, number];
export type BeliefPosition3 = readonly [number, number, number];
export type BeliefPosition = BeliefPosition2 | BeliefPosition3;

export type BeliefReport = {
  readonly id: string;
  readonly subject: string;
  readonly position: BeliefPosition;
  readonly confidence: number;
  readonly at: number;
  readonly source: string;
  readonly faction: string;
  readonly persistent?: boolean;
  readonly private?: boolean;
};

export type BeliefEntry = {
  readonly id: string;
  readonly subject: string;
  readonly position: number[];
  readonly confidence: number;
  readonly at: number;
  readonly source: string;
  readonly faction: string;
  readonly persistent: boolean;
  readonly private: boolean;
};

export type BeliefReportResult = {
  readonly accepted: boolean;
  readonly reason: 'stale' | null;
  readonly belief: BeliefEntry;
};

export type BeliefReject = {
  readonly id: string;
  readonly reason: 'stale' | 'trust';
  readonly source: string;
};

export type BeliefHearResult = {
  readonly accepted: readonly BeliefEntry[];
  readonly rejected: readonly BeliefReject[];
};

export type BeliefShareFilter = {
  readonly faction?: string;
  readonly minConfidence?: number;
};

export type BeliefScoreMap = { readonly [id: string]: number };

export type BeliefsSnapshot = {
  readonly ttl: number;
  readonly trustFloor: number;
  readonly entries: readonly BeliefEntry[];
  readonly trust: BeliefScoreMap;
  readonly threat: BeliefScoreMap;
};

export type BeliefsOptions = {
  readonly ttl?: number;
  readonly trustFloor?: number;
};

export type Beliefs = {
  report(entry: BeliefReport): BeliefReportResult;
  hear(reports: readonly BeliefReport[]): BeliefHearResult;
  recall(now: number): BeliefEntry[];
  share(now: number, filter?: BeliefShareFilter): BeliefEntry[];
  trust(source: string): number;
  setTrust(source: string, value: number): number;
  threat(subject: string): number;
  setThreat(subject: string, value: number): number;
  snapshot(): BeliefsSnapshot;
  restore(snapshot: BeliefsSnapshot): void;
};

export declare function createBeliefs(options?: BeliefsOptions): Beliefs;

declare const beliefs: {
  readonly createBeliefs: typeof createBeliefs;
};

export default beliefs;
