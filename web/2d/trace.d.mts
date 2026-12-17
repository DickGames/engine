/** Optional CPU diagnostics: tick timings, counters, owner bytes, and hash. */

export type TraceOptions = {
  capacity?: number;
  clock?: () => number;
};

export type TraceBag = {readonly [key: string]: number};

export type TraceEntry = {
  tick: number;
  hash: unknown;
  owners: TraceBag;
  counts: TraceBag;
  timings: TraceBag;
};

export type TraceSeriesEntry = {
  tick?: number;
  hash?: unknown;
};

export type TraceDivergence = {
  tick: number | undefined;
  expected: unknown;
  actual: unknown;
};

export type Trace = {
  begin(tick: number): void;
  measure<T>(label: string, fn: () => T): T;
  count(label: string, n?: number): void;
  allocate(owner: string, bytes: number): () => void;
  end(hash?: unknown): void;
  snapshot(): TraceEntry[];
  owners(): TraceBag;
};

export function createTrace(options?: TraceOptions): Trace;

/** Compare [{tick,hash}] series; null if equal. Missing side is undefined. */
export function firstDivergence(
  expected: readonly TraceSeriesEntry[],
  actual: readonly TraceSeriesEntry[],
): TraceDivergence | null;
