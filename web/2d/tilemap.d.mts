export type TilemapOrientation = 'orthogonal' | 'isometric';
export type TilemapLayerType = 'tile' | 'collision' | 'cost' | 'data';
export type TilemapDtype =
  | 'uint8'
  | 'uint16'
  | 'uint32'
  | 'int8'
  | 'int16'
  | 'int32'
  | 'float32'
  | 'float64';

export type TilemapTypedArray =
  | Uint8Array
  | Uint16Array
  | Uint32Array
  | Int8Array
  | Int16Array
  | Int32Array
  | Float32Array
  | Float64Array;

export type TilemapProperties = {readonly [key: string]: unknown};

export type TilemapAnimationFrameInput = {
  tileId?: number;
  tileid?: number;
  id?: number;
  duration: number;
};

export type TilemapAnimationInput =
  | ReadonlyArray<TilemapAnimationFrameInput>
  | {
      frames: ReadonlyArray<TilemapAnimationFrameInput>;
      loop?: boolean;
    };

export type TilemapAnimationFrame = {
  readonly tileId: number;
  readonly duration: number;
  readonly end: number;
};

export type TilemapAnimation = {
  readonly frames: readonly TilemapAnimationFrame[];
  readonly totalDuration: number;
  readonly loop: boolean;
};

export type TilemapTileDef = {
  id: number;
  solid: boolean;
  cost: number;
  properties: TilemapProperties;
  animation?: TilemapAnimation;
};

export type TilemapTileInput = {
  solid?: boolean;
  cost?: number;
  animation?: TilemapAnimationInput;
  properties?: TilemapProperties;
};

export type TilemapLayerSpec = {
  name: string;
  type?: TilemapLayerType;
  dtype?: TilemapDtype;
  data?: ArrayLike<number>;
  visible?: boolean;
  opacity?: number;
  offsetX?: number;
  offsetY?: number;
  properties?: TilemapProperties;
};

export type TilemapLayer = {
  name: string;
  type: TilemapLayerType;
  dtype: string;
  data: TilemapTypedArray;
  visible: boolean;
  opacity: number;
  offsetX: number;
  offsetY: number;
  properties: TilemapProperties;
};

export type TilemapObjectShape =
  | 'rect'
  | 'point'
  | 'ellipse'
  | 'polygon'
  | 'polyline';

export type TilemapPoint = {x: number; y: number};

export type TilemapObjectId = string | number;

export type TilemapObject = {
  id: TilemapObjectId;
  name: string;
  type: string;
  layer: string;
  shape: TilemapObjectShape;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  visible: boolean;
  gid: number | null;
  properties: TilemapProperties;
  points?: TilemapPoint[];
};

export type TilemapObjectInput = {
  id?: TilemapObjectId | null;
  name?: string;
  type?: string;
  class?: string;
  layer?: string;
  shape?: TilemapObjectShape;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  visible?: boolean;
  gid?: number | null;
  point?: boolean;
  ellipse?: boolean;
  polygon?: ReadonlyArray<TilemapPoint>;
  polyline?: ReadonlyArray<TilemapPoint>;
  points?: ReadonlyArray<TilemapPoint>;
  properties?: TilemapProperties;
};

export type TilemapChunk = {
  index: number;
  cx: number;
  cy: number;
  x: number;
  y: number;
  width: number;
  height: number;
  revision: number;
};

export type TilemapCellInfo = {
  index: number;
  col: number;
  row: number;
  inBounds: boolean;
  solid: boolean;
  cost: number;
  properties: TilemapProperties;
  layers: {readonly [name: string]: number};
};

export type TilemapNeighbor = {
  index: number;
  col: number;
  row: number;
  solid: boolean;
  cost: number;
};

export type TilemapWorldCell = {
  x: number;
  y: number;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
};

export type TilemapResolvedTile = {
  tileId: number;
  resolvedId: number;
  frameIndex: number;
  tile: TilemapTileDef | null;
  animated: boolean;
};

export type TilemapQueryPoint = {
  col: number;
  row: number;
  index: number;
  inBounds: boolean;
  solid: boolean;
  cost: number;
};

export type TilemapRectCell = {
  index: number;
  col: number;
  row: number;
  solid: boolean;
  cost: number;
};

export type TilemapViewport = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TilemapRenderCell = {
  layer: string;
  layerIndex: number;
  index: number;
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  tileId: number;
  resolvedId: number;
  frameIndex: number;
  tile: TilemapTileDef | null;
  baseTile: TilemapTileDef | null;
  opacity: number;
};

export type TilemapRenderOptions = {
  time?: number;
  skipEmpty?: boolean;
  margin?: number;
  layers?: readonly string[];
};

export type TilemapFindFilter = {
  name?: string;
  type?: string;
  layer?: string;
  visible?: boolean;
  bounds?: {x: number; y: number; width: number; height: number};
};

export type TilemapOptions = {
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  orientation?: TilemapOrientation;
  chunkSize?: number;
  chunkWidth?: number;
  chunkHeight?: number;
  tiles?:
    | ReadonlyMap<number, TilemapTileInput>
    | {readonly [id: string]: TilemapTileInput};
  layers?: ReadonlyArray<TilemapLayerSpec>;
  objects?: ReadonlyArray<TilemapObjectInput>;
};

export type Tilemap = {
  readonly width: number;
  readonly height: number;
  readonly size: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly orientation: TilemapOrientation;
  readonly chunkWidth: number;
  readonly chunkHeight: number;
  readonly chunksX: number;
  readonly chunksY: number;
  readonly chunkCount: number;
  readonly revision: number;
  readonly time: number;
  readonly layers: TilemapLayer[];
  readonly objects: TilemapObject[];
  hasLayer(name: string): boolean;
  layer(name: string): TilemapLayer;
  get(layerName: string, index: number): number;
  set(layerName: string, index: number, value: number): boolean;
  getAt(layerName: string, col: number, row: number): number;
  setAt(layerName: string, col: number, row: number, value: number): boolean;
  fill(layerName: string, value: number): number;
  inBounds(col: number, row: number): boolean;
  index(col: number, row: number): number;
  coords(index: number): {col: number; row: number};
  chunkForIndex(index: number): TilemapChunk;
  chunkAt(col: number, row: number): TilemapChunk;
  isChunkDirty(cx: number, cy: number): boolean;
  changedChunks(): TilemapChunk[];
  consumeChangedChunks(): TilemapChunk[];
  clearChangedChunks(): number;
  markAllChunksDirty(): void;
  tile(id: number): TilemapTileDef | null;
  resolveTile(tileId: number, timeMs?: number): TilemapResolvedTile;
  isSolid(index: number): boolean;
  isSolid(col: number, row: number): boolean;
  isSolidAt(col: number, row: number): boolean;
  cost(index: number): number;
  cost(col: number, row: number): number;
  costAt(col: number, row: number): number;
  cell(index: number): TilemapCellInfo;
  cell(col: number, row: number): TilemapCellInfo;
  neighbors(
    col: number,
    row: number,
    options?: {diagonal?: boolean; passableOnly?: boolean},
  ): TilemapNeighbor[];
  cellToWorld(col: number, row: number): TilemapWorldCell;
  worldToCell(worldX: number, worldY: number): {col: number; row: number};
  queryPoint(worldX: number, worldY: number): TilemapQueryPoint;
  queryRect(x: number, y: number, w: number, h: number): TilemapRectCell[];
  collidesRect(
    x: number,
    y: number,
    w: number,
    h: number,
    options?: {outOfBoundsSolid?: boolean},
  ): boolean;
  addObject(raw: TilemapObjectInput): TilemapObject;
  getObject(id: TilemapObjectId): TilemapObject | null;
  removeObject(id: TilemapObjectId): boolean;
  findObjects(filter?: TilemapFindFilter): TilemapObject[];
  setTime(ms: number): number;
  step(dtMs: number): number;
  renderVisible(
    viewport: TilemapViewport,
    callback: (cell: TilemapRenderCell) => void,
    opts?: TilemapRenderOptions,
  ): number;
};

export type TiledDiagnostic = {
  severity: 'error' | 'warning';
  code: string;
  path: string;
  message: string;
  field?: unknown;
};

export type TiledImportOptions = {
  strict?: boolean;
  throwOnError?: boolean;
  chunkSize?: number;
  chunkWidth?: number;
  chunkHeight?: number;
};

export type TiledImportResult = {
  ok: boolean;
  map: Tilemap | null;
  diagnostics: TiledDiagnostic[];
};

export function createTilemap(options: TilemapOptions): Tilemap;

export function importTiled(
  source: string | {readonly [key: string]: unknown},
  options?: TiledImportOptions,
): TiledImportResult;
