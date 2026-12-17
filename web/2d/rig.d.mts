export type RigBoneDef = {
  id: string;
  parent?: string | null;
  x: number;
  y: number;
  angle: number;
  length: number;
};

export type RigBonePatch = {
  x?: number;
  y?: number;
  angle?: number;
  length?: number;
};

export type RigJoint = {
  x: number;
  y: number;
  angle: number;
  endX: number;
  endY: number;
};

export type RigPoint = {
  x: number;
  y: number;
};

export type RigSkinInfluence = {
  bone: string;
  x: number;
  y: number;
  weight: number;
};

export type RigSkinVertex = readonly RigSkinInfluence[];

export type Rig = {
  set(id: string, patch: RigBonePatch): void;
  joint(id: string): RigJoint;
  attach(id: string, x: number, y: number): RigPoint;
  solve(rootId: string, childId: string, x: number, y: number, bend?: number): void;
  skin(vertices: readonly RigSkinVertex[]): RigPoint[];
};

export function createRig(bones: readonly RigBoneDef[]): Rig;