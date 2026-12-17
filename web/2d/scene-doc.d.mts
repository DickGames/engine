/** Version-1 scene document expand: prefab chains, merges, flat parent-first nodes. */

export type SceneDocJsonPrimitive = null | boolean | number | string;

export type SceneDocJsonValue =
  | SceneDocJsonPrimitive
  | SceneDocJsonValue[]
  | {readonly [key: string]: SceneDocJsonValue};

export type SceneDocComponentValue = {
  readonly [key: string]: SceneDocJsonValue;
};

export type SceneDocComponents = {
  readonly [name: string]: SceneDocComponentValue;
};

export type SceneDocNode = {
  id: string;
  prefab?: string;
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
  components?: SceneDocComponents;
  children?: readonly SceneDocNode[];
};

export type SceneDocPrefab = {
  prefab?: string;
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
  components?: SceneDocComponents;
  children?: readonly SceneDocNode[];
};

export type SceneDoc = {
  version: 1;
  prefabs?: {readonly [name: string]: SceneDocPrefab};
  nodes: readonly SceneDocNode[];
};

export type ExpandedSceneNode = {
  path: string;
  parent: string | null;
  id: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  width: number;
  height: number;
  visible: boolean;
  opacity: number;
  tags: string[];
  components: {[name: string]: {[key: string]: SceneDocJsonValue}};
};

export function expandScene(doc: SceneDoc): ExpandedSceneNode[];
