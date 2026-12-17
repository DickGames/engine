/** Pure stack inventory: weight/volume caps, reservations, equip, wear/repair. */

export type InventoryCatalogEntry = {
  weight: number;
  volume: number;
  slot?: string;
  durability?: number;
};

export type InventoryLimits = {
  weight?: number;
  volume?: number;
};

export type InventoryReservedEntry = {
  id: string;
  n: number;
};

export type InventorySnapshot = {
  items: Record<string, number>;
  reserved: Record<string, InventoryReservedEntry>;
  equipped: Record<string, string>;
  durability: Record<string, number>;
};

export type Inventory = {
  add(id: string, n?: number): number;
  reserve(token: string, id: string, n?: number): number;
  release(token: string): number;
  consume(token: string): number;
  available(id: string): number;
  transfer(other: Inventory, id: string, n?: number): number;
  equip(id: string): string;
  unequip(slot: string): string;
  wear(id: string, amount: number): number;
  repair(id: string, amount: number): number;
  snapshot(): InventorySnapshot;
  restore(snapshot: InventorySnapshot): void;
};

export function createInventory(
  catalog: Record<string, InventoryCatalogEntry>,
  limits?: InventoryLimits,
): Inventory;

export default createInventory;
