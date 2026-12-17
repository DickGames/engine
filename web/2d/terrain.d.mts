export type HexPoint = {x: number; y: number};
export type HexCell = {col: number; row: number};

export type TerrainOptions = {
  hex?: boolean;
  chunkSize?: number;
};

export type TerrainChange = [index: number, id: number];

export type Terrain = {
  width: number;
  height: number;
  hex: boolean;
  chunkSize: number;
  chunksX: number;
  chunksY: number;
  readonly revision: number;
  get(x: number, y: number): number;
  mask(x: number, y: number): number;
  set(x: number, y: number, id: number): number[];
  takeDirty(): number[];
  changes(): TerrainChange[];
  restore(changes: ReadonlyArray<readonly [number, number]>): number[];
};

export function hexCenter(col: number, row: number, size: number): HexPoint;
export function hexCell(x: number, y: number, size: number): HexCell;

export function createTerrain(
  width: number,
  height: number,
  cells: ArrayLike<number>,
  options?: TerrainOptions,
): Terrain;
