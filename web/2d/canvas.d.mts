export function createCanvas(
  canvas: HTMLCanvasElement,
  atlas: CanvasImageSource & {readonly width: number; readonly height: number},
): {
  draw(commands: {readonly data: Float32Array; readonly count: number}): void;
  dispose(): void;
};
