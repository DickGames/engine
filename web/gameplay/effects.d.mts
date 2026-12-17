/** Bounded ticking status effects for Mauri 2D/3D gameplay. */

export type EffectKind = string;

export type EffectInput = {
  id: string;
  kind: EffectKind;
  source: string;
  duration: number;
  period?: number;
  amount?: number;
};

export type EffectView = {
  id: string;
  kind: EffectKind;
  source: string;
  duration: number;
  period?: number;
  amount?: number;
};

export type EffectTick = {
  id: string;
  kind: 'damage' | 'heal';
  source: string;
  amount: number;
  at: number;
  effect: EffectKind;
};

export type EffectSnapshotRow = {
  id: string;
  kind: EffectKind;
  source: string;
  duration: number;
  left: number;
  since: number;
  period?: number;
  amount?: number;
};

export type EffectsSnapshot = {
  time: number;
  max: number;
  effects: EffectSnapshotRow[];
  immune: string[];
};

export type EffectsOptions = {
  max?: number;
};

export type Effects = {
  apply(effect: EffectInput): EffectView;
  step(ticks?: number): EffectTick[];
  setImmune(kind: EffectKind, flag?: boolean): boolean;
  list(): EffectView[];
  snapshot(): EffectsSnapshot;
  restore(snapshot: EffectsSnapshot): void;
};

export type AuraOrigin =
  | {x: number; y: number}
  | readonly [number, number]
  | {position: readonly [number, number]};

export type AuraCandidate = {
  id: string;
  x?: number;
  y?: number;
  position?: readonly [number, number];
  ally?: boolean;
};

export type AuraHit = {
  id: string;
  x: number;
  y: number;
};

export function aura(
  origin: AuraOrigin,
  candidates: readonly AuraCandidate[],
  radius: number,
): AuraHit[];

export function createEffects(options?: EffectsOptions): Effects;

export default createEffects;
