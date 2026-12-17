/** Entity component store: requires/conflicts, links, JSON snapshots. */

export type JsonPrimitive = null | boolean | number | string;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | {readonly [key: string]: JsonValue};

export type ComponentDefinition = {
  readonly requires?: readonly string[];
  readonly conflicts?: readonly string[];
  readonly defaults?: {readonly [key: string]: JsonValue};
};

export type ComponentDefinitions = {
  readonly [name: string]: ComponentDefinition;
};

export type ComponentRecord = {
  readonly [name: string]: JsonValue;
};

export type ComponentPatch = {
  readonly add?: ComponentRecord;
  readonly remove?: readonly string[];
};

export type ComponentLink = {
  readonly from: string;
  readonly relation: string;
  readonly to: string;
};

export type EntityLinks = {
  readonly out: readonly {readonly relation: string; readonly to: string}[];
  readonly in: readonly {readonly relation: string; readonly from: string}[];
};

export type EntityView = {
  readonly id: string;
  readonly components: {readonly [name: string]: JsonValue};
  readonly links: EntityLinks;
};

export type ComponentsSnapshot = {
  readonly version: 1;
  readonly entities: readonly {
    readonly id: string;
    readonly components: {readonly [name: string]: JsonValue};
  }[];
  readonly links: readonly ComponentLink[];
};

export type EntityExplain = {
  readonly id: string;
  readonly components: readonly string[];
  readonly order: readonly string[];
  readonly requires: {readonly [name: string]: readonly string[]};
  readonly conflicts: readonly (readonly [string, string])[];
  readonly links: EntityLinks;
};

export type Components = {
  spawn(id: string, componentsRecord?: ComponentRecord): EntityView;
  patch(id: string, change: ComponentPatch): EntityView;
  get(id: string): EntityView;
  link(from: string, relation: string, to: string): ComponentLink;
  despawn(id: string): void;
  snapshot(): ComponentsSnapshot;
  restore(snap: ComponentsSnapshot): ComponentsSnapshot;
  explain(id: string): EntityExplain;
};

export function createComponents(definitions: ComponentDefinitions): Components;
