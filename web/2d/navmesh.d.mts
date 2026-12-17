export type NavPoint = [x: number, y: number];

export type NavRegion = {
  id: string;
  points: ReadonlyArray<NavPoint>;
  enabled?: boolean;
};

export type NavLink = {
  from: string;
  to: string;
  a: NavPoint;
  b: NavPoint;
  bidirectional?: boolean;
};

export type NavMesh = {
  route(start: NavPoint, end: NavPoint): NavPoint[];
  setEnabled(id: string, enabled: boolean): void;
  locate(point: NavPoint): string | null;
  readonly revision: number;
};

export function createNavMesh(
  regions: ReadonlyArray<NavRegion>,
  links?: ReadonlyArray<NavLink>,
): NavMesh;
