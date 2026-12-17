/** Local deterministic in-memory replica for Mauri 2D/3D (no wire encoding). */

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | {readonly [key: string]: Json};

export type ReplicaViewer = {
  id: string;
  interest: readonly string[];
};

export type ReplicaUpsert = {
  id: string;
  owner: string;
  revision: number;
  data: Json;
};

export type ReplicaPatch = {
  seq: number;
  epoch: number;
  upserts: readonly ReplicaUpsert[];
  removed: readonly string[];
  full?: boolean;
};

export type ReplicaEntity = {
  id: string;
  owner: string;
  revision: number;
  data: Json;
};

export type ReplicaSnapshot = {
  viewer: string;
  epoch: number;
  seq: number;
  entities: ReplicaEntity[];
};

export type Replica = {
  apply(patch: ReplicaPatch): ReplicaSnapshot;
  snapshot(): ReplicaSnapshot;
};

export type WorldEntity = {
  owner: string;
  private?: Json;
  readonly [key: string]: Json | undefined;
};

export type World = {
  entities: {readonly [id: string]: WorldEntity};
};

export type ProjectedEntity = {
  id: string;
  owner: string;
  readonly [key: string]: Json;
};

export type ProjectedView = {
  viewer: string;
  entities: ProjectedEntity[];
};

export function projectView(world: World, viewer: ReplicaViewer): ProjectedView;

export function createReplica(viewer: ReplicaViewer): Replica;

export default createReplica;
