/** Authoritative grid tactics: intents, ray hits, reactions, forecast. */

export type MissionCell = {
  readonly x: number;
  readonly y: number;
};

export type MissionActorInput = {
  readonly id: string;
  readonly owner: string;
  readonly team: string;
  readonly hp: number;
  readonly ap: number;
  readonly x: number;
  readonly y: number;
  readonly power?: number;
  readonly initiative?: number;
};

export type MissionActor = {
  readonly id: string;
  readonly owner: string;
  readonly team: string;
  readonly hp: number;
  readonly maxHp: number;
  readonly ap: number;
  readonly maxAp: number;
  readonly x: number;
  readonly y: number;
  readonly power: number;
  readonly initiative: number;
  readonly guarding: boolean;
};

export type MissionConfig = {
  readonly width: number;
  readonly height: number;
  readonly walls?: readonly MissionCell[];
  readonly solids?: readonly MissionCell[];
  readonly cover?: readonly MissionCell[];
  readonly actors: readonly MissionActorInput[];
  readonly moveCost?: number;
  readonly attackCost?: number;
  readonly guardCost?: number;
};

export type MissionIntentMove = {
  readonly type: 'move';
  readonly actor: string;
  readonly owner: string;
  readonly version: number;
  readonly x: number;
  readonly y: number;
};

export type MissionIntentAttack = {
  readonly type: 'attack';
  readonly actor: string;
  readonly owner: string;
  readonly version: number;
  readonly target: string;
};

export type MissionIntentGuard = {
  readonly type: 'guard';
  readonly actor: string;
  readonly owner: string;
  readonly version: number;
};

export type MissionIntent = MissionIntentMove | MissionIntentAttack | MissionIntentGuard;

export type MissionEvent = {
  readonly type: string;
  readonly tag?: string;
  readonly from?: string;
  readonly to?: string;
  readonly actor?: string;
  readonly team?: string;
  readonly damage?: number;
  readonly cover?: boolean;
  readonly hp?: number;
  readonly x?: number;
  readonly y?: number;
  readonly cost?: number;
  readonly steps?: number;
};

export type MissionStatus = {
  readonly round: number;
  readonly version: number;
  readonly actor: string | null;
  readonly team: string | null;
  readonly owner: string | null;
  readonly ap: number;
  readonly pending: boolean;
  readonly victory: string | null;
  readonly living: readonly string[];
  readonly events: readonly MissionEvent[];
};

export type MissionHitEvent = {
  readonly type: 'hit';
  readonly tag: string;
  readonly from: string;
  readonly to: string;
  readonly damage: number;
  readonly cover: boolean;
  readonly hp: number;
};

export type MissionMoveReceipt = {
  readonly type: 'move';
  readonly cost: number;
  readonly steps: number;
  readonly reactions: readonly MissionHitEvent[];
  readonly status: MissionStatus;
};

export type MissionAttackReceipt = {
  readonly type: 'attack';
  readonly cost: number;
  readonly hit: MissionHitEvent;
  readonly cover: boolean;
  readonly status: MissionStatus;
};

export type MissionGuardReceipt = {
  readonly type: 'guard';
  readonly cost: number;
  readonly status: MissionStatus;
};

export type MissionReceipt = MissionMoveReceipt | MissionAttackReceipt | MissionGuardReceipt;

export type MissionRayHit =
  | {
      readonly kind: 'wall';
      readonly x: number;
      readonly y: number;
      readonly cover: boolean;
      readonly cells: readonly MissionCell[];
    }
  | {
      readonly kind: 'actor';
      readonly actor: string;
      readonly x: number;
      readonly y: number;
      readonly cover: boolean;
      readonly cells: readonly MissionCell[];
    }
  | {
      readonly kind: 'clear';
      readonly x: number;
      readonly y: number;
      readonly cover: boolean;
      readonly cells: readonly MissionCell[];
    };

export type MissionPending = {
  readonly actors: readonly MissionActor[];
  readonly order: readonly string[];
  readonly cursor: number;
  readonly round: number;
  readonly version: number;
  readonly events: readonly MissionEvent[];
};

export type MissionSnapshot = {
  readonly version: 1;
  readonly width: number;
  readonly height: number;
  readonly moveCost: number;
  readonly attackCost: number;
  readonly guardCost: number;
  readonly walls: readonly MissionCell[];
  readonly cover: readonly MissionCell[];
  readonly actors: readonly MissionActor[];
  readonly order: readonly string[];
  readonly cursor: number;
  readonly round: number;
  readonly stateVersion: number;
  readonly pending: MissionPending | null;
  readonly events: readonly MissionEvent[];
};

export type MissionForecast = {
  readonly receipt: MissionReceipt;
  readonly status: MissionStatus;
  readonly actors: readonly MissionActor[];
  readonly events: readonly MissionEvent[];
  readonly victory: string | null;
};

export type Mission = {
  status(): MissionStatus;
  list(): MissionActor[];
  walls(): MissionCell[];
  cover(): MissionCell[];
  ray(fromId: string, toId: string): MissionRayHit;
  apply(intent: MissionIntent): MissionReceipt;
  undo(): MissionStatus;
  commit(): MissionStatus;
  preview(intent: MissionIntent): MissionForecast;
  snapshot(): MissionSnapshot;
  restore(snapshot: MissionSnapshot): MissionSnapshot;
};

export function rayCells(x0: number, y0: number, x1: number, y1: number): MissionCell[];

export function createMission(config: MissionConfig): Mission;

export default createMission;
