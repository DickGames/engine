/** Geometry-aware sight and acoustics with AABB obstacles for Mauri 2D/3D. */

export type SensePosition2 = readonly [number, number];
export type SensePosition3 = readonly [number, number, number];
export type SensePosition = SensePosition2 | SensePosition3;

export type SenseBounds = {
  readonly min: SensePosition;
  readonly max: SensePosition;
};

export type SenseObstacle = {
  readonly id: string;
  readonly min: number[];
  readonly max: number[];
  readonly opacity: number;
  readonly attenuation: number;
};

export type SenseObstacleInput = {
  readonly id: string;
  readonly min: SensePosition;
  readonly max: SensePosition;
  readonly opacity?: number;
  readonly attenuation?: number;
};

export type SenseSource = {
  readonly id: string;
  readonly position: number[];
  readonly noise: number;
  readonly light: number;
};

export type SenseSourceInput = {
  readonly id: string;
  readonly position: SensePosition;
  readonly noise?: number;
  readonly light?: number;
};

export type SenseObserver = {
  readonly id: string;
  readonly position: SensePosition;
  readonly direction?: SensePosition;
  readonly range?: number;
  readonly hearing?: number;
  readonly fov?: number;
};

export type SenseKind = 'sight' | 'sound';

export type SenseHit = {
  readonly id: string;
  readonly kind: SenseKind;
  readonly position: number[];
  readonly confidence: number;
  readonly distance: number;
  readonly remembered: boolean;
  readonly source: string;
};

export type SenseObserveResult = {
  readonly sight: SenseHit[];
  readonly sound: SenseHit[];
};

export type SenseMemoryEntry = {
  readonly observerId: string;
  readonly id: string;
  readonly kind: SenseKind;
  readonly position: number[];
  readonly peak: number;
  readonly distance: number;
  readonly observedAt: number;
  readonly source: string;
};

export type SensesSnapshot = {
  readonly version: 1;
  readonly cellSize: number;
  readonly light: number;
  readonly weather: number;
  readonly ttl: number;
  readonly obstacles: readonly SenseObstacle[];
  readonly sources: readonly SenseSource[];
  readonly memory: readonly SenseMemoryEntry[];
};

export type SensesOptions = {
  readonly cellSize?: number;
  readonly light?: number;
  readonly weather?: number;
  readonly ttl?: number;
};

export type Senses = {
  setObstacle(input: SenseObstacleInput): SenseObstacle;
  moveObstacle(id: string, bounds: SenseBounds): SenseObstacle;
  removeObstacle(id: string): void;
  getObstacle(id: string): SenseObstacle;
  listObstacles(): SenseObstacle[];
  setSource(input: SenseSourceInput): SenseSource;
  removeSource(id: string): void;
  getSource(id: string): SenseSource;
  listSources(): SenseSource[];
  setLight(value: number): number;
  setWeather(value: number): number;
  light(): number;
  weather(): number;
  listSight(observer: SenseObserver): SenseHit[];
  listSound(observer: SenseObserver): SenseHit[];
  observe(observer: SenseObserver, tick: number): SenseObserveResult;
  remember(observerId: string, tick: number, hits: readonly SenseHit[]): void;
  recall(observerId: string, tick: number): SenseHit[];
  snapshot(): SensesSnapshot;
  restore(snapshot: SensesSnapshot): void;
};

export declare function createSenses(options?: SensesOptions): Senses;

declare const senses: {
  readonly createSenses: typeof createSenses;
};

export default senses;
