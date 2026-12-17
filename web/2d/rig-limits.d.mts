export type RigLimitTuple = readonly [min: number, max: number];

export type RigLimitObject = {
  min?: number;
  max?: number;
};

export type RigLimitRange = RigLimitTuple | RigLimitObject;

export type RigLimitsMap = Record<string, RigLimitRange>;

export type RigPoseBoneAngles = {
  angle?: number;
  [field: string]: number | undefined;
};

export type RigPoseBoneValue = number | RigPoseBoneAngles;

export type RigPose = Record<string, RigPoseBoneValue>;

export type SkinPoint = {
  x: number;
  y: number;
};

export type SkinDrawable = CanvasImageSource & {
  naturalWidth?: number;
  videoWidth?: number;
  width?: number;
  naturalHeight?: number;
  videoHeight?: number;
  height?: number;
};

export function constrainPose(pose: RigPose, limits?: RigLimitsMap | null): RigPose;

export function drawSkin(
  ctx: CanvasRenderingContext2D,
  image: SkinDrawable,
  points: readonly SkinPoint[],
  uv: readonly SkinPoint[],
  triangles: readonly number[],
): void;