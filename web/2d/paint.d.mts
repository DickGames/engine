/** Structural advanced frame v1 consumed by Canvas 2D paint. */
export type Frame = {
  readonly version: 1;
  readonly data: Float32Array;
  readonly count: number;
  readonly batches: ReadonlyArray<{
    readonly start: number;
    readonly count: number;
    readonly page: number;
    readonly filter: 'nearest' | 'linear';
    readonly clip: readonly [number, number, number, number] | null;
  }>;
};

export type AtlasPage = CanvasImageSource & {
  readonly width: number;
  readonly height: number;
};

export function createPaint(
  canvas: HTMLCanvasElement,
  pages: ReadonlyArray<AtlasPage>,
): {
  draw(frame: Frame): void;
  replace(page: number, atlas: AtlasPage): void;
  dispose(): void;
  readonly lost: boolean;
};
