/** Pure camera rigs for Mauri 2D/3D. */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec = Vec2 | Vec3;

export type CameraPose = {
  readonly position: number[];
  readonly zoom?: number;
};

export type FollowInput = {
  readonly position: Vec;
  readonly target: Vec;
  readonly velocity?: Vec;
  readonly dt: number;
  readonly damping: number;
  readonly lookahead?: number;
  readonly zoom?: number;
};

export type FollowResult = {
  readonly position: number[];
  readonly goal: number[];
  readonly zoom?: number;
};

export type FrameTarget =
  | Vec
  | {
      readonly position: Vec;
      readonly weight?: number;
    };

export type FrameBoxInput = {
  readonly targets: readonly FrameTarget[];
  readonly width: number;
  readonly height: number;
  readonly padding?: number;
};

export type FrameBoxResult = {
  readonly position: number[];
  readonly zoom: number;
  readonly bounds: {
    readonly min: number[];
    readonly max: number[];
  };
};

export type RayHit = {
  readonly t: number;
  readonly id: string;
};

export type ThirdPersonInput = {
  readonly pivot: Vec;
  readonly desired: Vec;
  readonly hits?: readonly RayHit[];
  readonly skin?: number;
};

export type ThirdPersonResult = {
  readonly position: number[];
  readonly t: number;
  readonly hit: RayHit | null;
};

export type EaseName = 'linear' | 'smoothstep' | 'easeInOut';
export type EaseFn = (t: number) => number;
export type Ease = EaseName | EaseFn;

export function follow(input: FollowInput): FollowResult;

export function frameBox(input: FrameBoxInput): FrameBoxResult;

export function thirdPerson(input: ThirdPersonInput): ThirdPersonResult;

export function cut(to: CameraPose): CameraPose;

export function blend(
  from: CameraPose,
  to: CameraPose,
  t: number,
  ease?: Ease,
): CameraPose;

declare const camera: {
  follow: typeof follow;
  frameBox: typeof frameBox;
  thirdPerson: typeof thirdPerson;
  cut: typeof cut;
  blend: typeof blend;
};

export default camera;
