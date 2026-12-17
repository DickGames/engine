export function createRegions<V = unknown>(options: {
  load(x: number, y: number, signal: AbortSignal): PromiseLike<V> | V;
  release?(value: V): void;
  limit?: number;
}): {
  focus(cx: number, cy: number, radius: number): Promise<void>;
  get(x: number, y: number): V | undefined;
  keys(): Array<[number, number]>;
  dispose(): void;
};

export default createRegions;
