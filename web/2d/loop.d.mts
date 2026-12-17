type LoopPage = {
  hidden?: boolean;
  addEventListener?(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener?(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | EventListenerOptions,
  ): void;
} | null;

type LoopFocus = {
  addEventListener?(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener?(
    type: string,
    listener: (event: Event) => void,
    options?: boolean | EventListenerOptions,
  ): void;
} | null;

/** Stage-1 game loop: event/invalidate or continuous fixed step with interpolation. */
export function createLoop(options?: {
  mode?: 'event' | 'fixed';
  stepMs?: number;
  maxCatchup?: number;
  update?: (dt: number) => void;
  draw?: (alpha: number) => void;
  page?: LoopPage;
  focus?: LoopFocus;
}): {
  invalidate(): void;
  pause(reason: string): void;
  resume(reason: string): void;
  stop(): void;
  start(): void;
  /** Advance with a host timestamp in ms. Returns whether a frame ran. */
  tick(now: number): boolean;
  dispose(): void;
  readonly mode: 'event' | 'fixed';
  readonly paused: boolean;
  readonly stopped: boolean;
  readonly disposed: boolean;
  readonly alpha: number;
  readonly steps: number;
  reasons(): string[];
};
