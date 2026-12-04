export function createFramePacer(options?: {
  page?: Document | null;
  events?: Window | null;
  holdMs?: number;
  activeFps?: number;
}): {
  invalidate(): void;
  wake(): void;
  readonly mode: "active" | "animated" | "static" | "hidden";
  readonly targetFps: number;
  readonly paced: boolean;
  due(now: number, options?: {
    moving?: boolean;
    loading?: boolean;
    animated?: boolean;
    tier?: number;
  }): boolean;
  dispose(): void;
};
