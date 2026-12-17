export type CharacterPose = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CharacterSurfaceId = string | number;

export type CharacterSurface = {
  id: CharacterSurfaceId;
  x: number;
  y: number;
  w: number;
  h: number;
  dx?: number;
  dy?: number;
  slope?: 'up' | 'down';
  oneWay?: boolean;
};

export type CharacterMoveResult = {
  x: number;
  y: number;
  grounded: boolean;
  support: CharacterSurfaceId | null;
};

export type Character = {
  move(
    dx: number,
    dy: number,
    surfaces?: ReadonlyArray<CharacterSurface> | null,
  ): CharacterMoveResult;
  dropThrough(): void;
};

export function createCharacter(pose: CharacterPose): Character;

export type RigidPose2 = {
  x: number;
  y: number;
  angle: number;
};

export type PolygonHull = readonly (readonly [number, number])[];

export type PolygonMovingSupportCommonOptions = {
  anchorX?: number;
  anchorY?: number;
  maxSlope?: number;
  contactTol?: number;
  teleportDist?: number;
  teleportAngle?: number;
};

export type PolygonMovingSupportOptions =
  | (PolygonMovingSupportCommonOptions & { hull: PolygonHull; hulls?: never })
  | (PolygonMovingSupportCommonOptions & {
      /** Convex pieces in one shared body-local frame; vertex X/Y are authored as-is. */
      hulls: readonly PolygonHull[];
      hull?: never;
    });

export type PolygonRiderState = {
  revision: number;
  attached: boolean;
  /** Convex piece index when support was created with hulls[]. */
  piece: number;
  edge: number;
  u: number;
  localFootX: number;
  localFootY: number;
};

export type PolygonPlatformStep = {
  prev: RigidPose2;
  next: RigidPose2;
  revision?: number;
};

export type PolygonFootContact = {
  footX: number;
  footY: number;
  jump?: boolean;
  /** Detach and skip bind/snap for this step; feet stay at contact (no ride). */
  dropThrough?: boolean;
};

export type PolygonStepOptions = {
  snap?: boolean;
};

export type PolygonStepResult = {
  footX: number;
  footY: number;
  attached: boolean;
  stale: boolean;
  /** Pose jumped past teleportDist/teleportAngle; attachment clears, no ride this step. */
  teleported: boolean;
  jumped: boolean;
  /** contact.dropThrough was true; attachment cleared, no bind/snap this step. */
  droppedThrough: boolean;
};

export type PolygonMovingSupport = {
  /** First convex piece (same as hulls[0]). */
  readonly hull: PolygonHull;
  readonly hulls: readonly PolygonHull[];
  readonly anchorX: number;
  readonly anchorY: number;
  createRiderState(revision?: number): PolygonRiderState;
  step(
    state: PolygonRiderState,
    platform: PolygonPlatformStep,
    contact: PolygonFootContact,
    options?: PolygonStepOptions,
  ): PolygonStepResult;
};

export function createPolygonMovingSupport(
  options: PolygonMovingSupportOptions,
): PolygonMovingSupport;
