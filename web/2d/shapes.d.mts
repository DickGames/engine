export type Point2 = readonly [number, number];

export type ShapeStyle = {
  fill?: string | CanvasGradient | CanvasPattern;
  stroke?: string | CanvasGradient | CanvasPattern;
  width?: number;
};

export type GradientStop = readonly [offset: number, color: string];

export type ShapesTarget =
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D
  | HTMLCanvasElement
  | OffscreenCanvas;

export type SpriteOrderItem = {
  layer?: number;
  z?: number;
  y?: number;
  pivotY?: number;
};

export type Shapes = {
  line(points: readonly Point2[], style?: ShapeStyle): void;
  polygon(points: readonly Point2[], style?: ShapeStyle): void;
  curve(points: readonly Point2[], style?: ShapeStyle): void;
  circle(x: number, y: number, r: number, style?: ShapeStyle): void;
  mask(points: readonly Point2[], draw: () => void): void;
  gradient(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    stops: readonly GradientStop[],
  ): CanvasGradient;
};

export function createShapes(target: ShapesTarget): Shapes;

export function orderSprites<T extends SpriteOrderItem>(items: readonly T[]): T[];
