/** Phased topo schedule with read/write conflict gates and bounded concurrency. */

export type ParallelPhase =
  | 'input'
  | 'simulation'
  | 'physics'
  | 'events'
  | 'presentation';

export type ParallelSystemRun = (
  ctx: unknown,
  dt: number,
  signal?: AbortSignal,
) => unknown | PromiseLike<unknown>;

export type ParallelSystem = {
  id: string;
  phase: ParallelPhase;
  after?: readonly string[];
  reads?: readonly string[];
  writes?: readonly string[];
  run: ParallelSystemRun;
  dispose?(): void;
};

export type ParallelScheduleOptions = {
  limit?: number;
};

export type ParallelStepOptions = {
  signal?: AbortSignal;
};

export type ParallelSchedule = {
  readonly order: string[];
  step(
    ctx: unknown,
    dt: number,
    options?: ParallelStepOptions,
  ): Promise<unknown[]>;
  dispose(): void;
};

export function createParallelSchedule(
  systems: readonly ParallelSystem[],
  options?: ParallelScheduleOptions,
): ParallelSchedule;
