/** Pure ability energy, cooldowns, and reserve/commit/cancel for Mauri. */

export type AbilitySpec = {
  cost: number;
  cooldown: number;
};

export type AbilityCheck = {
  ok: boolean;
  reason: '' | 'disabled' | 'busy' | 'cooldown' | 'energy';
};

export type AbilityReserveReceipt = {
  id: string;
  cost: number;
  cooldown: number;
};

export type AbilityCommitReceipt = {
  id: string;
  cooldown: number;
};

export type AbilityCancelReceipt = {
  id: string;
  refund: number;
};

export type AbilityReservedEntry = {
  id: string;
  cost: number;
  cooldown: number;
};

export type AbilitiesConfig = {
  energy: number;
  maxEnergy: number;
  regen: number;
};

export type AbilitiesSnapshot = {
  energy: number;
  maxEnergy: number;
  regen: number;
  cooldowns: Record<string, number>;
  reserved: Record<string, AbilityReservedEntry>;
};

export type AbilitiesBook = {
  check(id: string, spec: AbilitySpec, allowed?: boolean): AbilityCheck;
  reserve(token: string, id: string, spec: AbilitySpec): AbilityReserveReceipt;
  commit(token: string): AbilityCommitReceipt;
  cancel(token: string): AbilityCancelReceipt;
  tick(n?: number): void;
  snapshot(): AbilitiesSnapshot;
  restore(snapshot: AbilitiesSnapshot): void;
};

export function createAbilities(config: AbilitiesConfig): AbilitiesBook;

export default createAbilities;