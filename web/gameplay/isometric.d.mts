export interface Point2D { x: number; y: number; }
export interface Point3D { x: number; y: number; z: number; }
export interface DepthObject { id: string | number; x: number; y: number; z: number; }
export interface PlatformPose { x: number; y: number; angle: number; }

export function projectIso(x: number, y: number, z: number, tileWidth: number, tileHeight: number, elevation: number): Point2D;
export function inverseIso(x: number, y: number, z: number, tileWidth: number, tileHeight: number, elevation: number): Point2D;
export function depthSort(objects: readonly DepthObject[]): DepthObject[];
export function carryPoint(point: Point2D, oldPlatform: PlatformPose, newPlatform: PlatformPose): Point2D;
