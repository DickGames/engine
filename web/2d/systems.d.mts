/** Optional standalone system schedule: phased, topologically ordered, pausable. */

export type SystemPhase =
  | 'input'
  | 'simulation'
  | 'physics'
  | 'events'
  | 'presentation';

export type SystemRun = (ctx: unknown, dt: number) => void;

export type System = {
  id: string;
  phase: SystemPhase;
  after?: readonly string[];
  run: SystemRun;
  dispose?(): void;
};

export type Schedule = {
  readonly order: string[];
  step(ctx: unknown, dt: number): void;
  pause(id: string): void;
  resume(id: string): void;
  dispose(): void;
};

export function createSchedule(systems: readonly System[]): Schedule;
