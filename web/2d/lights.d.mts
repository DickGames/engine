export type LightSegment = readonly [
  x1: number,
  y1: number,
  x2: number,
  y2: number,
];

export type LightPoint = {
  x: number;
  y: number;
  radius: number;
  intensity?: number;
};

export type LightsDrawOptions = {
  darkness?: number;
  lights?: readonly LightPoint[];
  segments?: readonly LightSegment[];
};

export type LightsCanvas = HTMLCanvasElement | OffscreenCanvas;

export type LightsContext =
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D;

export type Lights = {
  draw(ctx: LightsContext, options?: LightsDrawOptions): void;
  dispose(): void;
};

export function visibility(
  x: number,
  y: number,
  radius: number,
  segments?: readonly LightSegment[] | null,
): [number, number][];

export function createLights(canvas: LightsCanvas): Lights;
