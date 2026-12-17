/** Harbor convoy: two-seat thrust mission. Same contract as Rust. */

export type ConvoyState = readonly [
  version: 1,
  tick: number,
  position: number,
  velocity: number,
  npc: number,
  energy: number,
  hp: number,
  district: number,
  done: number,
];

export type ConvoyStateMutable = [
  version: 1,
  tick: number,
  position: number,
  velocity: number,
  npc: number,
  energy: number,
  hp: number,
  district: number,
  done: number,
];

export type ConvoySnapshot = {
  readonly version: 1;
  readonly state: ConvoyStateMutable;
};

export type ConvoyDivergence = {
  readonly index: number;
  readonly expected: ConvoyStateMutable | undefined;
  readonly actual: ConvoyStateMutable | undefined;
};

export type Convoy = {
  state(): ConvoyStateMutable;
  step(p0: number, p1: number): ConvoyStateMutable;
  snapshot(): ConvoySnapshot;
  restore(snapshot: ConvoySnapshot): ConvoyStateMutable;
};

export const INITIAL: ConvoyState;

export function valid(state: readonly number[]): boolean;

export function step(
  state: readonly number[],
  p0: number,
  p1: number,
): ConvoyStateMutable;

export function snapshot(state: readonly number[]): ConvoySnapshot;

export function restore(snapshot: ConvoySnapshot): ConvoyStateMutable;

export function trace(
  inputs: readonly (readonly [number, number])[],
  start?: readonly number[],
): ConvoyStateMutable[];

export function firstDivergence(
  expected: readonly (readonly number[])[],
  actual: readonly (readonly number[])[],
): ConvoyDivergence | null;

export function createConvoy(initial?: readonly number[]): Convoy;

export default createConvoy;
