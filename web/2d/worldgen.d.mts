export type WorldgenTileFn = (height: number, wx: number, wy: number) => number;

export type WorldgenOptions = {
  seed?: number;
  size?: number;
  octaves?: number;
  frequency?: number;
  lacunarity?: number;
  persistence?: number;
  maxSlope?: number;
  tile?: WorldgenTileFn;
};

export type WorldgenChunk = {
  cx: number;
  cy: number;
  size: number;
  heights: Float32Array;
  costs: Uint8Array;
  tiles: Int32Array;
};

export type WorldgenEdit = [wx: number, wy: number, tile: number];

export type Worldgen = {
  seed: number;
  size: number;
  octaves: number;
  frequency: number;
  lacunarity: number;
  persistence: number;
  maxSlope: number;
  height(wx: number, wy: number): number;
  slope(wx: number, wy: number): number;
  cost(wx: number, wy: number): number;
  tile(wx: number, wy: number): number;
  chunk(cx: number, cy: number): WorldgenChunk;
  setTile(wx: number, wy: number, tile?: number): void;
  edits(): WorldgenEdit[];
  restore(edits: ReadonlyArray<readonly [number, number, number]>): WorldgenEdit[];
};

export function createWorldgen(options?: WorldgenOptions): Worldgen;
export default createWorldgen;
