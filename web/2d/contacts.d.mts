export type ContactId = string | number;

export type Aabb = {
  kind: 'aabb';
  x: number;
  y: number;
  w: number;
  h: number;
};

export type Circle = {
  kind: 'circle';
  x: number;
  y: number;
  r: number;
};

export type Shape = Aabb | Circle;

export type Bounds = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type AabbLike = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type CircleLike = {
  x: number;
  y: number;
  r: number;
};

export type ShapeLike =
  | Shape
  | (AabbLike & {kind?: 'aabb'; r?: undefined})
  | (CircleLike & {kind?: 'circle'; w?: undefined});

export type RaycastHit = {
  t: number;
  x: number;
  y: number;
  nx: number;
  ny: number;
};

export type SweepHit = {
  t: number;
  nx: number;
  ny: number;
  x: number;
  y: number;
};

export type ContactHit = RaycastHit & {id: ContactId};

export type ContactPair = {
  a: ContactId;
  b: ContactId;
  sensor: boolean;
};

export type ContactLayers = {
  layers?: number;
  mask?: number;
};

export type ContactBodyInput = ContactLayers & {
  id: ContactId;
  x: number;
  y: number;
  kind?: 'aabb' | 'circle';
  w?: number;
  h?: number;
  r?: number;
  sensor?: boolean;
  oneWay?: boolean;
  data?: unknown;
};

export type ContactBody = {
  id: ContactId;
  kind: 'aabb' | 'circle';
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  layers: number;
  mask: number;
  sensor: boolean;
  oneWay: boolean;
  data?: unknown;
};

export type ContactQueryOptions = ContactLayers & {
  ignore?: ReadonlySet<ContactId> | Iterable<ContactId>;
  includeSensors?: boolean;
};

export type ContactMoveOptions = ContactQueryOptions & {
  response?: 'slide' | 'bounce' | 'stop';
  iterations?: number;
  restitution?: number;
  skin?: number;
};

export type ContactMoveResult = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  hits: ContactHit[];
  grounded: boolean;
};

export type ContactSweepMover =
  | ContactId
  | (AabbLike & {id?: ContactId})
  | {id: ContactId; w?: undefined};

export type SpatialIndex = {
  readonly cellSize: number;
  readonly size: number;
  clear(): void;
  insert(id: ContactId, box: AabbLike): void;
  remove(id: ContactId): boolean;
  get(id: ContactId): Bounds | null;
  query(box: AabbLike, out?: ContactId[]): ContactId[];
};

export type Contacts = {
  readonly size: number;
  clear(): void;
  set(body: ContactBodyInput): ContactBody;
  delete(id: ContactId): boolean;
  get(id: ContactId): ContactBody | null;
  overlaps(id: ContactId, out?: ContactPair[]): ContactPair[];
  pairs(out?: ContactPair[]): ContactPair[];
  raycast(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist?: number,
    opts?: ContactQueryOptions,
  ): ContactHit | null;
  sweep(
    mover: ContactSweepMover,
    dx: number,
    dy: number,
    opts?: ContactQueryOptions,
  ): ContactHit | null;
  move(
    bodyOrId: ContactId | (AabbLike & ContactLayers & {id?: ContactId}),
    dx: number,
    dy: number,
    opts?: ContactMoveOptions,
  ): ContactMoveResult;
};

export type ContactsOptions = {
  cellSize?: number;
};

export function aabb(x: number, y: number, w: number, h: number): Aabb;
export function circle(x: number, y: number, r: number): Circle;
export function boundsOf(shape: ShapeLike): Bounds;
export function overlapAabb(a: AabbLike, b: AabbLike): boolean;
export function overlapCircle(a: CircleLike, b: CircleLike): boolean;
export function overlapAabbCircle(box: AabbLike, c: CircleLike): boolean;
export function overlapShapes(a: ShapeLike, b: ShapeLike): boolean;
export function masksPass(
  aLayers: number,
  aMask: number,
  bLayers: number,
  bMask: number,
): boolean;
export function bodiesMasked(a: ContactLayers, b: ContactLayers): boolean;
export function raycastAabb(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxT: number,
  box: AabbLike,
): RaycastHit | null;
export function sweepAabb(
  mover: AabbLike,
  dx: number,
  dy: number,
  obstacle: AabbLike,
): SweepHit | null;
export function createSpatialIndex(cellSize?: number): SpatialIndex;
export function createContacts(options?: ContactsOptions): Contacts;
