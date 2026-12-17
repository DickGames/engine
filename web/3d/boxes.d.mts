export type BoxPrimitive = {
  readonly p: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly color: readonly [number, number, number];
  readonly rot?: readonly [number, number, number];
  readonly metal?: number;
  readonly rough?: number;
  readonly emissive?: number;
};

export type BoxRendererCamera = {
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly viewport?: readonly [number, number, number, number];
  readonly reflections?: boolean;
};

export type BoxRendererClearColors = {
  readonly main: readonly [number, number, number];
  readonly reflection: readonly [number, number, number];
  readonly shadow: readonly [number, number, number];
};

export type BoxRendererOptions = {
  readonly water?: boolean | { readonly extent?: number };
  readonly sun?: readonly [number, number, number];
  readonly shadowMapSize?: number;
  readonly sunDistance?: number;
  readonly lightProjection?: {
    readonly fovRadians?: number;
    readonly aspect?: number;
    readonly near?: number;
    readonly far?: number;
  };
  readonly perspective?: {
    readonly fovRadians?: number;
    readonly near?: number;
    readonly far?: number;
  };
  readonly clearColor?:
    | readonly [number, number, number]
    | {
        readonly main?: readonly [number, number, number];
        readonly reflection?: readonly [number, number, number];
        readonly shadow?: readonly [number, number, number];
      };
};

export type BoxRendererResolvedOptions = {
  readonly water: boolean;
  readonly waterExtent: number;
  readonly sun: readonly [number, number, number];
  readonly shadowMapSize: number;
  readonly sunDistance: number;
  readonly lightProjection: {
    readonly fovRadians: number;
    readonly aspect: number;
    readonly near: number;
    readonly far: number;
  };
  readonly perspective: {
    readonly fovRadians: number;
    readonly near: number;
    readonly far: number;
  };
  readonly clearColor: BoxRendererClearColors;
};

export type BoxRenderer = {
  render(boxes: readonly BoxPrimitive[], camera: BoxRendererCamera): void;
  resize(): void;
  dispose(): void;
};

export declare const DEFAULT_BOX_RENDERER_OPTIONS: BoxRendererResolvedOptions;

export function normalizeBoxRendererOptions(options?: BoxRendererOptions): BoxRendererResolvedOptions;

export function validateBox(box: unknown, index?: number): asserts box is BoxPrimitive;

export function validateBoxList(boxes: unknown): asserts boxes is BoxPrimitive[];

export function validateBoxRendererCamera(camera: unknown): asserts camera is BoxRendererCamera;

export function createBoxRenderer(canvas: HTMLCanvasElement, options?: BoxRendererOptions): BoxRenderer;