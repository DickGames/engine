/** Pure deterministic world-time calendar for Mauri 2D/3D. */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | {readonly [key: string]: JsonValue};

export type PrecisionBand = 'full' | 'route' | 'background';

export type PrecisionBands = {
  readonly near: number;
  readonly far: number;
};

export type ScheduleEvent = {
  readonly id: string;
  readonly at: number;
  readonly actor: string;
  readonly payload: JsonValue;
};

export type ScheduleInput = {
  readonly id: string;
  readonly at: number;
  readonly actor: string;
  readonly payload?: JsonValue;
};

export type SimulationSnapshot = {
  readonly version: 1;
  readonly tick: number;
  readonly pending: readonly ScheduleEvent[];
  readonly delivered: readonly string[];
};

export type Simulation = {
  schedule(event: ScheduleInput): ScheduleEvent;
  advance(to: number): ScheduleEvent[];
  snapshot(): SimulationSnapshot;
  restore(snapshot: SimulationSnapshot): void;
};

export type RecurringInput = {
  readonly id: string;
  readonly every: number;
  readonly actor: string;
  readonly payload?: JsonValue;
  readonly from?: number;
  readonly until?: number;
  readonly count?: number;
};

export function precision(distance: number, bands: PrecisionBands): PrecisionBand;

export function expandRecurring(input: RecurringInput): ScheduleEvent[];

export function nextOccurrence(from: number, every: number, after: number): number;

export function createSimulation(options?: {readonly tick?: number}): Simulation;

export default createSimulation;
