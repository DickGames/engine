export type RgbaBytes = Uint8Array | Uint8ClampedArray;

export type HeightfieldNormalsOptions = {
  strength?: number;
  out?: RgbaBytes;
};

export type NormalPointLight = {
  x: number;
  y: number;
  z?: number;
  radius?: number;
  intensity?: number;
  color?: readonly [number, number, number];
  ambient?: number | readonly [number, number, number];
};

export type NormalLightOptions = {
  out?: RgbaBytes;
};

export type ColorMatrixOptions = {
  out?: RgbaBytes;
};

export function heightfieldToNormals(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  opts?: HeightfieldNormalsOptions,
): RgbaBytes;

export function normalLight(
  color: RgbaBytes,
  normals: RgbaBytes,
  width: number,
  height: number,
  light: NormalPointLight,
  opts?: NormalLightOptions,
): RgbaBytes;

export function colorMatrix(
  rgba: RgbaBytes,
  width: number,
  height: number,
  matrix: ArrayLike<number>,
  opts?: ColorMatrixOptions,
): RgbaBytes;
