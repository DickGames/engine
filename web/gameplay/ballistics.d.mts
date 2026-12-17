/** Pure ballistic intercept + AoE for Mauri 2D/3D. */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec = Vec2 | Vec3;

export type BallisticShot = {
  readonly origin: Vec;
  readonly speed: number;
  readonly gravity: Vec;
};

export type BallisticTarget = {
  readonly position: Vec;
  readonly velocity?: Vec;
};

export type InterceptPrefer = 'low' | 'high';

export type InterceptOptions = {
  readonly maxTime?: number;
  readonly steps?: number;
  readonly samples?: number;
  readonly prefer?: InterceptPrefer;
  readonly obstructed?: (from: readonly number[], to: readonly number[]) => boolean;
};

export type InterceptHit = {
  readonly ok: true;
  readonly time: number;
  readonly velocity: number[];
  readonly impact: number[];
  readonly samples: number[][];
  readonly arc: InterceptPrefer;
};

export type InterceptMiss = {
  readonly ok: false;
  readonly reason: 'unreachable' | 'obstructed';
};

export type InterceptResult = InterceptHit | InterceptMiss;

export type AoeShape = 'circle' | 'cone';

export type AoeQuery = {
  readonly origin: Vec;
  readonly shape: AoeShape;
  readonly radius: number;
  readonly teams?: readonly string[];
  readonly direction?: Vec;
  readonly halfAngle?: number;
};

export type AoeEntity = {
  readonly id: string;
  readonly position: Vec;
  readonly team?: string;
};

export type AoeHit = {
  readonly id: string;
  readonly position: number[];
  readonly distance: number;
  readonly team?: string;
};

export function intercept(
  shot: BallisticShot,
  target: BallisticTarget,
  options?: InterceptOptions,
): InterceptResult;

export function aoe(query: AoeQuery, entities: readonly AoeEntity[]): AoeHit[];

declare const ballistics: {
  intercept: typeof intercept;
  aoe: typeof aoe;
};

export default ballistics;
