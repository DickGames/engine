/** Four floats per particle: pos.x, pos.y, vel.x, vel.y. */
export type ParticlesGPU = {
  step(dt: number): void;
  read(): Promise<Float32Array>;
  readonly lost: boolean;
  dispose(): void;
  restore(): Promise<void>;
  destroyDevice(): void;
};

export function createParticlesGPU(
  canvas: HTMLCanvasElement,
  data: Float32Array,
): Promise<ParticlesGPU>;
