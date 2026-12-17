/** Nested container tree: recursive weight/volume/slots, atomic moves, equip pickup. */

export type ContainerCatalogEntry = {
  weight: number;
  volume: number;
  slots?: number;
  capacityWeight?: number;
  capacityVolume?: number;
  slot?: string;
};

export type ContainerItemRecord = {
  kind: string;
  parent: string | null;
};

export type ContainersSnapshot = {
  items: Record<string, ContainerItemRecord>;
  equipped: Record<string, string>;
};

export type ContainerLoad = {
  weight: number;
  volume: number;
  slots: number;
};

export type Containers = {
  create(id: string, kind: string): void;
  remove(id: string): void;
  put(id: string, parent: string): string;
  take(id: string): string | null;
  move(id: string, parent: string): string;
  equip(id: string): string;
  unequip(slot: string): string;
  pickup(id: string): string;
  parent(id: string): string | null;
  children(id: string): string[];
  load(id: string): ContainerLoad;
  snapshot(): ContainersSnapshot;
  restore(snapshot: ContainersSnapshot): void;
};

export function createContainers(
  catalog: Record<string, ContainerCatalogEntry>,
): Containers;

export default createContainers;
