export type PhysicsBodyKind = 'dynamic' | 'fixed';

export type PhysicsAddOptions = {
  kind?: PhysicsBodyKind;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  radius?: number;
  sensor?: boolean;
  ccd?: boolean;
};

export type PhysicsOptions = {
  gravity?: number;
};

export type PhysicsPair = [a: number, b: number];

export type PhysicsDebugBody = {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  angle: number;
  sensor: boolean;
};

export type PhysicsWorld = {
  add(options?: PhysicsAddOptions): number;
  step(dt: number): void;
  position(id: number): number[];
  velocity(id: number): number[];
  impulse(id: number, x: number, y: number): void;
  remove(id: number): boolean;
  contacts(): PhysicsPair[];
  sensors(): PhysicsPair[];
  joint(
    a: number,
    b: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): void;
  sleeping(id: number): boolean;
  debug(): PhysicsDebugBody[];
  dispose(): void;
};

export function createPhysics(
  bytes: ArrayBuffer | ArrayBufferView | WebAssembly.Module,
  options?: PhysicsOptions,
): Promise<PhysicsWorld>;
