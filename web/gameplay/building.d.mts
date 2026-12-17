export interface Grid {
  readonly generation?: number;
  readonly structures?: {id:string,cells:number[],supports:number[]}[];
  readonly width: number;
  readonly height: number;
  readonly blocked: number[];
  readonly exits: [number, number][];
}

export interface PlaceProposal {
  readonly cells: number[];
  readonly supports?: number[];
  readonly prerequisites?: number[];
}

export interface Receipt {
  readonly id: string;
  readonly cells: number[];
}

export interface PlaceResult {
  readonly grid: Grid;
  readonly receipt: Receipt;
}

export function place(grid: Grid, proposal: PlaceProposal): PlaceResult;
export function demolish(grid: Grid, receipt: Receipt): Grid;
export function upgrade(grid: Grid, receipt: Receipt, proposal: { readonly add: number[] }): Grid;
