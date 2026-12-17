/** Nine floats per sprite: x, y, w, h, u, v, uw, vh, opacity. */
export type SpriteCommands = {
  readonly data: Float32Array;
  readonly count: number;
};

export type AtlasSource = {
  readonly width: number;
  readonly height: number;
};

export type WebGL2Backend = {
  draw(commands: SpriteCommands): void;
  dispose(): void;
};

export function createWebGL2(
  canvas: HTMLCanvasElement,
  atlas: AtlasSource,
): WebGL2Backend;
