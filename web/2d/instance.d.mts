/** Flat expandScene-style record; `createInstance` defaults omitted numeric fields. */
export type InstanceRecord = {
  path: string;
  parent?: string | null;
  id?: string;
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  width?: number;
  height?: number;
  visible?: boolean;
  opacity?: number;
  tags?: readonly string[];
  components?: {readonly [name: string]: {readonly [key: string]: unknown}};
};

/** Live node `data` after expandScene → createInstance (required layout + components). */
export type InstanceNodeData = InstanceRecord & {
  width: number;
  height: number;
  components: {readonly [name: string]: {readonly [key: string]: unknown}};
};

export type InstanceGroupOptions = {
  layer?: 'modal' | 'hud' | 'world';
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  width?: number;
  height?: number;
  data?: unknown;
};

export type InstanceWorldTransform = {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
};

export type InstanceNode = {
  parent: InstanceNode | null;
  children: InstanceNode[];
  layer: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  data: InstanceNodeData;
  alive: boolean;
  readonly signal: AbortSignal;
  group(options?: InstanceGroupOptions): InstanceNode;
  add(child: InstanceNode): InstanceNode;
  remove(child: InstanceNode): boolean;
  set(props?: InstanceGroupOptions): InstanceNode;
  world(): InstanceWorldTransform;
  local(wx: number, wy: number): {x: number; y: number};
  contains(wx: number, wy: number): boolean;
  on(
    type: string,
    fn: (payload: unknown, node: InstanceNode) => void,
  ): () => boolean;
  off(type: string, fn: (payload: unknown, node: InstanceNode) => void): void;
  emit(type: string, payload?: unknown): boolean;
  delay(ms: number, fn: () => void): () => void;
  every(ms: number, fn: () => void): () => void;
  subscribe(release: () => void): () => void;
  run<T>(work: (signal: AbortSignal) => T | PromiseLike<T>): Promise<T | undefined>;
  destroy(): void;
};

/** Minimal `createScene()` surface — avoids importing scene types. */
export type InstanceHostNode = {
  alive: boolean;
  data: unknown;
  group(options?: InstanceGroupOptions): InstanceHostNode;
  subscribe(release: () => void): () => void;
  destroy(): void;
};

export type InstanceScene = {
  group(options?: InstanceGroupOptions): InstanceHostNode;
};

export type InstanceFactory = (
  node: InstanceNode,
  options: unknown,
) => void | (() => void);

export type SceneInstance = {
  find(path: string): InstanceNode | null;
  tagged(tag: string): InstanceNode[];
  visit(
    fn: (node: InstanceNode, opacity: number, path: string) => void,
  ): void;
  dispose(): void;
};

export function createInstance(
  scene: InstanceScene,
  records: readonly InstanceRecord[],
  factories?: Record<string, InstanceFactory>,
): SceneInstance;

export default createInstance;
