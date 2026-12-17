/** Deterministic sight/sound sensing and TTL memory for 2D/3D entities. */

export type PerceptionPosition2 = readonly [number, number];
export type PerceptionPosition3 = readonly [number, number, number];
export type PerceptionPosition = PerceptionPosition2 | PerceptionPosition3;

export type PerceptionEntity = {
  id: string;
  position: PerceptionPosition;
  direction?: PerceptionPosition;
  noise?: number;
  light?: number;
};

export type SenseOptions = {
  range?: number;
  /** Sight field of view in radians. */
  fov?: number;
  hearing?: number;
  blocked?: (from: number[], to: number[]) => boolean;
};

export type PerceptionKind = 'sight' | 'sound';

export type PerceptionHit = {
  id: string;
  kind: PerceptionKind;
  position: number[];
  confidence: number;
};

export type MemoryOptions = {
  ttl?: number;
};

export type MemoryRecallEntry = {
  id: string;
  kind: PerceptionKind;
  position: number[];
  confidence: number;
  lastSeen: number;
};

export type MemorySnapshotEntry = {
  id: string;
  kind: PerceptionKind;
  position: number[];
  peak: number;
  observedAt: number;
};

export type MemorySnapshot = {
  ttl: number;
  entries: MemorySnapshotEntry[];
};

export type PerceptionMemory = {
  observe(tick: number, observations: readonly PerceptionHit[]): void;
  recall(tick: number): MemoryRecallEntry[];
  snapshot(): MemorySnapshot;
  restore(snapshot: MemorySnapshot): void;
};

export function sense(
  observer: PerceptionEntity,
  targets: readonly PerceptionEntity[],
  options?: SenseOptions,
): PerceptionHit[];

export function createMemory(options?: MemoryOptions): PerceptionMemory;

declare const perception: {
  sense: typeof sense;
  createMemory: typeof createMemory;
};

export default perception;