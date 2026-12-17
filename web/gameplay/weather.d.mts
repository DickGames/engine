/** Weather-driven grid terrain for Mauri 2D/3D. */

export type TerrainCell = {
  height: number;
  water: number;
  moisture: number;
  fire: number;
  vegetation: number;
};

export type Weather = {
  rain: number;
  heat: number;
  windX: number;
  windY: number;
};

export function advanceTerrain(
  cells: readonly TerrainCell[],
  width: number,
  weather: Weather,
): TerrainCell[];

export function travelCost(cell: TerrainCell): number;

export function visibility(weather: Weather): number;

export default advanceTerrain;
