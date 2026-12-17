export type SurfaceCanvas = HTMLCanvasElement | OffscreenCanvas;

export type Canvas2D =
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D;

export type SurfaceRect = {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  width?: number;
  height?: number;
};

export type SurfaceRectInput =
  | SurfaceRect
  | readonly [x: number, y: number, w: number, h: number];

export type SurfaceOptions = {
  width: number;
  height: number;
  create?: (width: number, height: number) => SurfaceCanvas;
};

export type SurfacePassOptions = {
  filter?: string;
  blend?: GlobalCompositeOperation;
  opacity?: number;
};

export type Surface = {
  readonly image: SurfaceCanvas;
  pass(
    draw: (ctx: Canvas2D, previous: SurfaceCanvas) => void,
    options?: SurfacePassOptions,
  ): Surface;
  resize(width: number, height: number): Surface;
  present(ctx: Canvas2D, rect?: SurfaceRect): Surface;
  dispose(): void;
};

export function createSurface(options: SurfaceOptions): Surface;

export function drawView(
  ctx: Canvas2D,
  rect: SurfaceRectInput,
  draw: (ctx: Canvas2D) => void,
): void;
