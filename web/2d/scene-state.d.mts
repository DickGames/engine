/** Version-1 JSON snapshot of a live createScene() tree. */

export type SceneStateLayer = 'modal' | 'hud' | 'world';

export type JsonPrimitive = null | boolean | number | string;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | {readonly [key: string]: JsonValue};

export type SceneStateNodeData = {
  path?: string;
  id?: string;
  visible?: boolean;
  opacity?: number;
  tags?: string[];
  metadata?: unknown;
  components?: {readonly [name: string]: unknown};
};

export type SceneStateNode = {
  alive: boolean;
  layer: SceneStateLayer;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  data?: unknown;
  children: readonly SceneStateNode[];
  group(options?: {
    layer?: SceneStateLayer;
    x?: number;
    y?: number;
    rotation?: number;
    scaleX?: number;
    scaleY?: number;
    width?: number;
    height?: number;
    data?: SceneStateNodeData;
  }): SceneStateNode;
  subscribe(release: () => void): unknown;
};

export type SceneStateScene = {
  root: SceneStateNode;
  group(options?: {
    layer?: SceneStateLayer;
    x?: number;
    y?: number;
    rotation?: number;
    scaleX?: number;
    scaleY?: number;
    width?: number;
    height?: number;
    data?: SceneStateNodeData;
  }): SceneStateNode;
  destroy(): void;
};

export type SceneStateCodec = {
  save?(node: SceneStateNode, value: unknown): JsonValue;
  load?(node: SceneStateNode, value: JsonValue): void | (() => void);
};

export type SceneStateCodecs = {
  readonly [component: string]: SceneStateCodec;
};

export type SceneStateSnapshotNode = {
  id: string;
  parent: string | null;
  layer: SceneStateLayer;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  visible: boolean;
  opacity: number;
  tags?: readonly string[];
  metadata?: JsonValue | null;
  components?: {readonly [name: string]: JsonValue};
};

export type SceneStateSnapshot = {
  version: 1;
  nodes: SceneStateSnapshotNode[];
};

export function captureScene(
  scene: SceneStateScene,
  codecs?: SceneStateCodecs,
): SceneStateSnapshot;

export function restoreScene<T extends SceneStateScene>(
  snapshot: SceneStateSnapshot,
  createScene: () => T,
  codecs?: SceneStateCodecs,
): T;
