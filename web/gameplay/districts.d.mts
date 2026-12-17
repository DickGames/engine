/** Pure persistent district ownership + offline workshops for Mauri 2D + 3D. */

export type DistrictStock = Readonly<Record<string, number>>;

export type DistrictEntity = {
  readonly id: string;
  readonly region: string;
  readonly owner: string;
  readonly revision: number;
  readonly stock: DistrictStock;
};

export type DistrictSpawnInput = {
  readonly id: string;
  readonly region: string;
  readonly owner: string;
  readonly stock?: DistrictStock;
};

export type DistrictHandoffInput = {
  readonly revision: number;
  readonly region?: string;
  readonly owner?: string;
};

export type DistrictJob = {
  readonly id: string;
  readonly entity: string;
  readonly from: string;
  readonly to: string;
  readonly rate: number;
  readonly total: number;
  readonly done: number;
  readonly start: number;
};

export type DistrictScheduleInput = {
  readonly id: string;
  readonly entity: string;
  readonly from: string;
  readonly to: string;
  readonly rate: number;
  readonly total: number;
};

export type DistrictsSnapshot = {
  readonly version: 1;
  readonly time: number;
  readonly active: string | null;
  readonly entities: readonly DistrictEntity[];
  readonly jobs: readonly DistrictJob[];
};

export type Districts = {
  spawn(input: DistrictSpawnInput): DistrictEntity;
  handoff(id: string, patch: DistrictHandoffInput): DistrictEntity;
  get(id: string): DistrictEntity;
  enter(region: string): string;
  schedule(input: DistrictScheduleInput): DistrictJob;
  advanceTo(time: number): number;
  snapshot(): DistrictsSnapshot;
  restore(snapshot: DistrictsSnapshot): void;
};

export function createDistricts(options?: {
  readonly time?: number;
  readonly active?: string | null;
}): Districts;

export default createDistricts;
