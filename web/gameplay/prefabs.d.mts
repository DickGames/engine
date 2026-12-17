/** Prefab templates with extends, multi-scene groups, generational slot pool. */

export type JsonPrimitive = null | boolean | number | string;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | {readonly [key: string]: JsonValue};

export type PrefabHandle = {
  readonly index: number;
  readonly generation: number;
};

export type PrefabComponentRecord = {
  readonly [name: string]: JsonValue;
};

export type PrefabLeafTemplate = {
  readonly extends?: string;
  readonly components?: PrefabComponentRecord;
  readonly remove?: readonly string[];
};

export type PrefabGroupLink = {
  readonly from: string;
  readonly relation: string;
  readonly to: string;
};

export type PrefabGroupTemplate = {
  readonly members: {readonly [localId: string]: PrefabLeafTemplate};
  readonly links?: readonly PrefabGroupLink[];
};

export type PrefabTemplate = PrefabLeafTemplate | PrefabGroupTemplate;

export type PrefabDefinitions = {
  readonly max?: number;
  readonly templates: {readonly [name: string]: PrefabTemplate};
};

export type PrefabResolveLeaf = {
  readonly components: PrefabComponentRecord;
};

export type PrefabResolveGroup = {
  readonly members: {readonly [localId: string]: PrefabComponentRecord};
  readonly links: readonly PrefabGroupLink[];
};

export type PrefabResolveResult = PrefabResolveLeaf | PrefabResolveGroup;

export type PrefabSpawnResult = {
  readonly scene: string;
  readonly template: string;
  readonly group: number;
  readonly members: {readonly [localId: string]: PrefabHandle};
};

export type PrefabEntityView = {
  readonly handle: PrefabHandle;
  readonly scene: string;
  readonly localId: string;
  readonly template: string;
  readonly group: number;
  readonly components: PrefabComponentRecord;
};

export type PrefabLink = {
  readonly from: PrefabHandle;
  readonly relation: string;
  readonly to: PrefabHandle;
};

export type PrefabEntityLinks = {
  readonly out: readonly {readonly relation: string; readonly to: PrefabHandle}[];
  readonly in: readonly {readonly relation: string; readonly from: PrefabHandle}[];
};

export type PrefabSnapshotEntity = {
  readonly index: number;
  readonly generation: number;
  readonly scene: string;
  readonly localId: string;
  readonly template: string;
  readonly group: number;
  readonly components: PrefabComponentRecord;
};

export type PrefabSnapshotGroup = {
  readonly id: number;
  readonly scene: string;
  readonly template: string;
  readonly members: readonly {readonly localId: string; readonly index: number}[];
};

export type PrefabsSnapshot = {
  readonly version: 1;
  readonly max: number;
  readonly nextGroup: number;
  readonly scenes: readonly string[];
  readonly generations: readonly number[];
  readonly free: readonly number[];
  readonly entities: readonly PrefabSnapshotEntity[];
  readonly groups: readonly PrefabSnapshotGroup[];
  readonly links: readonly PrefabLink[];
};

export type Prefabs = {
  resolve(name: string): PrefabResolveResult;
  loadScene(id: string): string;
  unloadScene(id: string): string;
  scenes(): string[];
  spawn(sceneId: string, templateName: string): PrefabSpawnResult;
  despawn(handle: PrefabHandle): void;
  get(handle: PrefabHandle): PrefabEntityView;
  record(handle: PrefabHandle): PrefabComponentRecord;
  link(from: PrefabHandle, relation: string, to: PrefabHandle): PrefabLink;
  linksOf(handle: PrefabHandle): PrefabEntityLinks;
  list(sceneId?: string): PrefabEntityView[];
  capacity(): number;
  available(): number;
  snapshot(): PrefabsSnapshot;
  restore(snap: PrefabsSnapshot): PrefabsSnapshot;
};

export function createPrefabs(definitions: PrefabDefinitions): Prefabs;

export default createPrefabs;
