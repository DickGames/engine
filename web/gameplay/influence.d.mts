/** Spatial influence fields + source auras for Mauri 2D/3D gameplay. */

export type InfluenceOp = 'add' | 'multiply';

export type InfluenceFalloff = 'none' | 'linear';

export type MaterialKind = 'wet' | 'fire' | 'ice';

export type MaterialResult = 'extinguish' | 'melt' | 'freeze';

export type InfluencePosition =
  | {x: number; y: number; z?: number}
  | readonly [number, number]
  | readonly [number, number, number];

export type InfluenceBodyInput = {
  x: number;
  y: number;
  z?: number;
  team?: string;
};

export type InfluenceBody = {
  id: string;
  x: number;
  y: number;
  z?: number;
  team?: string;
};

export type InfluenceModifierInput = {
  id: string;
  stat: string;
  amount: number;
  op: InfluenceOp;
  priority?: number;
  source?: string;
};

export type InfluenceModifier = {
  id: string;
  stat: string;
  amount: number;
  op: InfluenceOp;
  source: string;
  priority: number;
};

export type InfluenceAuraInput = {
  id: string;
  radius: number;
  team?: string;
  falloff?: InfluenceFalloff;
  priority?: number;
  modifiers: readonly InfluenceModifierInput[];
};

export type InfluenceAura = {
  id: string;
  source: string;
  radius: number;
  falloff: InfluenceFalloff;
  priority: number;
  team?: string;
  modifiers: InfluenceModifierInput[];
};

export type InfluenceDelta = {
  added: InfluenceModifier[];
  removed: InfluenceModifier[];
};

export type InfluenceSnapshotAura = {
  id: string;
  source: string;
  radius: number;
  falloff: InfluenceFalloff;
  priority: number;
  team?: string;
  modifiers: InfluenceModifierInput[];
};

export type InfluenceSnapshotBody = {
  id: string;
  x: number;
  y: number;
  z?: number;
  team?: string;
};

export type InfluenceSnapshot = {
  version: 1;
  cellSize: number;
  bodies: InfluenceSnapshotBody[];
  auras: InfluenceSnapshotAura[];
};

export type Influence = {
  readonly cellSize: number;
  place(id: string, body: InfluenceBodyInput): InfluenceBody;
  move(id: string, position: InfluencePosition): InfluenceDelta;
  remove(id: string): InfluenceDelta;
  attach(sourceId: string, aura: InfluenceAuraInput): InfluenceAura;
  detach(auraId: string): boolean;
  resolve(targetId: string): InfluenceModifier[];
  query(position: InfluencePosition, radius: number): InfluenceBody[];
  get(id: string): InfluenceBody;
  list(): InfluenceBody[];
  snapshot(): InfluenceSnapshot;
  restore(snapshot: InfluenceSnapshot): void;
};

export function materialInteract(a: MaterialKind, b: MaterialKind): MaterialResult | null;

export function createInfluence(cellSize: number): Influence;

export default createInfluence;
