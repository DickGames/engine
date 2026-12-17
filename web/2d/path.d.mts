export const UNREACHABLE: number;

export type Grid = {
  width: number;
  height: number;
  cells: number;
  path(from: number, to: number, costs: Uint8Array): number[];
  field(from: number, costs: Uint8Array): Uint32Array;
  range(from: number, maxCost: number, costs: Uint8Array): number[];
  los(from: number, to: number, costs: Uint8Array): boolean;
};

export function createGrid(width: number, height: number): Grid;
