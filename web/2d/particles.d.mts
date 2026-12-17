/** Options for creating a fixed-capacity CPU particle pool. */
export type ParticlePoolOptions = {
  gravityX?: number;
  gravityY?: number;
};

/** Dense SoA views for the live particle prefix `[0, count)`. */
export type ParticleData = {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly life: Float32Array;
  readonly maxLife: Float32Array;
  readonly size: Float32Array;
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
  readonly opacity: Float32Array;
};

/** Explicit kinematics and appearance for a single emitted particle. */
export type ParticleEmitOptions = {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  life: number;
  size?: number;
  r?: number;
  g?: number;
  b?: number;
  opacity?: number;
};

/** Structural frame target accepting sprite draws. */
export type ParticleFrameTarget = {
  sprite(
    x: number,
    y: number,
    w: number,
    h: number,
    options: {
      u: number;
      v: number;
      uw: number;
      vh: number;
      opacity: number;
      pivotX: number;
      pivotY: number;
      r: number;
      g: number;
      b: number;
      page: number;
      filter: 'nearest' | 'linear';
      clip: [number, number, number, number] | null;
    },
  ): void;
};

/** Sprite and fade options for drawing live particles into a frame. */
export type ParticleDrawOptions = {
  u?: number;
  v?: number;
  uw?: number;
  vh?: number;
  page?: number;
  filter?: 'nearest' | 'linear';
  clip?: [number, number, number, number] | null;
  pivotX?: number;
  pivotY?: number;
  fade?: boolean;
};

/** Deterministic fixed-capacity CPU particle pool. */
export type ParticlePool = {
  readonly version: 1;
  readonly capacity: number;
  readonly count: number;
  readonly gravityX: number;
  readonly gravityY: number;
  setGravity(gx: number, gy: number): void;
  readonly data: ParticleData;
  emit(options: ParticleEmitOptions): boolean;
  update(dt: number): void;
  draw(frame: ParticleFrameTarget, options?: ParticleDrawOptions): void;
  reset(): void;
};

export function createParticles(
  capacity: number,
  opts?: ParticlePoolOptions,
): ParticlePool;
