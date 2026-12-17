/** Optional GPU elapsed-time queries via EXT_disjoint_timer_query_webgl2. */

export type GpuTimerGl = {
  getExtension(name: string): unknown;
};

export type GpuTimerSample = {
  label: string;
  ns: number;
};

export type GpuTimer = {
  readonly supported: boolean;
  begin(label: string): void;
  end(): void;
  poll(): GpuTimerSample[];
  dispose(): void;
};

export function createGpuTimer(
  gl?: GpuTimerGl | null,
): GpuTimer;
export default createGpuTimer;
