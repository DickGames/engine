/** Seasonal streaming terrain for Mauri 2D/3D. */

export type SeasonName = 'spring' | 'summer' | 'autumn' | 'winter';

export type TerrainKind = 'water' | 'bank' | 'field' | 'wood' | 'rock';

export type CellMark = 'settlement' | 'road' | 'river' | 'bridge' | null;

export type SeasonCell = {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly terrain: TerrainKind;
  readonly biome: string;
  readonly vegetation: number;
  readonly mark: CellMark;
};

export type Settlement = {
  readonly x: number;
  readonly y: number;
};

export type SeasonChunk = {
  readonly cx: number;
  readonly cy: number;
  readonly size: number;
  readonly day: number;
  readonly season: SeasonName;
  readonly settlements: readonly Settlement[];
  readonly cells: readonly SeasonCell[];
};

export type TerrainEdit = {
  readonly height?: number;
  readonly terrain?: TerrainKind;
};

export type HarvestResult = {
  readonly yield: number;
  readonly cell: SeasonCell;
};

export type DayAdvance = {
  readonly day: number;
  readonly season: SeasonName;
};

export type SeasonEditRow = {
  readonly x: number;
  readonly y: number;
  readonly height?: number;
  readonly terrain?: TerrainKind;
};

export type SeasonHarvestRow = {
  readonly x: number;
  readonly y: number;
  readonly amount: number;
};

export type LoadedChunkRef = {
  readonly cx: number;
  readonly cy: number;
};

export type SeasonsSnapshot = {
  readonly version: 1;
  readonly seed: number;
  readonly chunkSize: number;
  readonly seasonLength: number;
  readonly day: number;
  readonly edits: readonly SeasonEditRow[];
  readonly harvests: readonly SeasonHarvestRow[];
  readonly loaded: readonly LoadedChunkRef[];
};

export type SeasonsOptions = {
  readonly seed?: number;
  readonly chunkSize?: number;
  readonly day?: number;
  readonly seasonLength?: number;
};

export type SeasonsWorld = {
  readonly seed: number;
  readonly chunkSize: number;
  readonly seasonLength: number;
  day(): number;
  season(): SeasonName;
  load(cx: number, cy: number): SeasonChunk;
  unload(cx: number, cy: number): void;
  get(cx: number, cy: number): SeasonChunk | null;
  cell(wx: number, wy: number): SeasonCell;
  edit(wx: number, wy: number, patch: TerrainEdit): SeasonCell;
  harvest(wx: number, wy: number, amount?: number): HarvestResult;
  advanceDay(days?: number): DayAdvance;
  loaded(): LoadedChunkRef[];
  snapshot(): SeasonsSnapshot;
  restore(snapshot: SeasonsSnapshot): SeasonsSnapshot;
};

export function seasonOf(day: number, seasonLength?: number): SeasonName;

export function createSeasons(options?: SeasonsOptions): SeasonsWorld;

export default createSeasons;
