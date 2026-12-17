/** Sixteen floats per instance; batched by page/filter/clip. */
export type FrameFilter = 'nearest' | 'linear';

export type FrameClip = [number, number, number, number];

export type FrameBatch = {
  start: number;
  count: number;
  page: number;
  filter: FrameFilter;
  clip: FrameClip | null;
};

export type FrameSpriteOptions = {
  u?: number;
  v?: number;
  uw?: number;
  vh?: number;
  opacity?: number;
  pivotX?: number;
  pivotY?: number;
  rotation?: number;
  r?: number;
  g?: number;
  b?: number;
  flipX?: boolean;
  flipY?: boolean;
  page?: number;
  filter?: FrameFilter;
  clip?: FrameClip | null;
};

/** Advanced sprite frame v1. Structural input for paint, gl-frame, and gpu-frame. */
export type Frame = {
  readonly version: 1;
  readonly data: Float32Array;
  readonly count: number;
  readonly batches: FrameBatch[];
  reset(): void;
  sprite(
    x: number,
    y: number,
    w: number,
    h: number,
    options?: FrameSpriteOptions,
  ): void;
};

export function createFrame(capacity?: number): Frame;
