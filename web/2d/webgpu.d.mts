/** Nine floats per sprite: x, y, w, h, u, v, uw, vh, opacity. */
export type SpriteCommands = {
  readonly data: Float32Array;
  readonly count: number;
};

export type AtlasSource = {
  readonly width: number;
  readonly height: number;
};

export type WebGPUBackend = {
  draw(commands: SpriteCommands): void;
  dispose(): void;
};

export function createWebGPU(
  canvas: HTMLCanvasElement,
  atlas: AtlasSource,
): Promise<WebGPUBackend>;
