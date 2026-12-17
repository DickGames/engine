export type SceneLayer = 'modal' | 'hud' | 'world';

export type WorldTransform = {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
};

export type SceneNodeProps = {
  layer?: SceneLayer;
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  width?: number;
  height?: number;
  data?: unknown;
};

/** Pointer-like payload for hit-tested `dispatch`; extra fields are preserved. */
export type SceneDispatchEvent = {
  x?: number;
  y?: number;
  [key: string]: unknown;
};

export interface SceneNode {
  parent: SceneNode | null;
  children: SceneNode[];
  layer: SceneLayer;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  data: unknown;
  alive: boolean;
  readonly signal: AbortSignal;
  group(options?: SceneNodeProps): SceneNode;
  add(child: SceneNode): SceneNode;
  remove(child: SceneNode): boolean;
  set(props?: SceneNodeProps): SceneNode;
  world(): WorldTransform;
  local(wx: number, wy: number): {x: number; y: number};
  contains(wx: number, wy: number): boolean;
  on(
    type: string,
    fn: (payload: unknown, node: SceneNode) => void,
  ): () => boolean;
  off(type: string, fn: (payload: unknown, node: SceneNode) => void): void;
  emit(type: string, payload?: unknown): boolean;
  delay(ms: number, fn: () => void): () => void;
  every(ms: number, fn: () => void): () => void;
  subscribe(release: () => void): () => void;
  run<T>(work: (signal: AbortSignal) => T | PromiseLike<T>): Promise<T | undefined>;
  destroy(): void;
}

export type Scene = {
  root: SceneNode;
  readonly disposed: boolean;
  readonly paused: boolean;
  /** Tokens passed to `pause`; null/undefined/'' rejected at runtime. */
  readonly reasons: readonly unknown[];
  readonly focus: SceneLayer | null;
  readonly signal: AbortSignal;
  now(): number;
  pause(reason: unknown): Scene;
  resume(reason: unknown): Scene;
  has(reason: unknown): boolean;
  allows(layer: SceneLayer): boolean;
  push(layer: SceneLayer): Scene;
  pop(): SceneLayer | null;
  group(options?: SceneNodeProps): SceneNode;
  delay(ms: number, fn: () => void): () => void;
  every(ms: number, fn: () => void): () => void;
  subscribe(release: () => void): () => void;
  run<T>(work: (signal: AbortSignal) => T | PromiseLike<T>): Promise<T | undefined>;
  tick(now?: number): number;
  hit(x: number, y: number, options?: {layer?: SceneLayer}): SceneNode | null;
  dispatch(type: string, event?: SceneDispatchEvent): SceneNode | null;
  destroy(): void;
};

export function createScene(options?: {clock?: () => number}): Scene;
