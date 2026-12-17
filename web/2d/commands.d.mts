/** Nine floats per sprite: x, y, w, h, u, v, uw, vh, opacity. */
export function createCommands(capacity?: number): {
  readonly data: Float32Array;
  readonly count: number;
  reset(): void;
  sprite(
    x: number,
    y: number,
    w: number,
    h: number,
    u?: number,
    v?: number,
    uw?: number,
    vh?: number,
    opacity?: number,
  ): void;
};
