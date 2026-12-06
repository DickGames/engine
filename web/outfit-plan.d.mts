export type OutfitVariant = "rigid" | "packed";
export interface PassCounts {
  forward: number;
  shadow: number;
}
export interface OutfitGroup extends PassCounts {
  id: string;
  rigid: PassCounts;
  packed: PassCounts;
  current?: OutfitVariant;
}
export function planOutfits(
  groups: readonly OutfitGroup[],
  options?: { margin?: number },
): {
  choices: {
    id: string;
    variant: OutfitVariant;
    costs: Record<OutfitVariant, number>;
    draws: number;
  }[];
  draws: number;
};
