/** Signed orbit input in radians, bounded by the allowed lead over the visible body. */
export function steeringOrbitDelta(view: number, body: number, delta: number, maxLead: number): number;

/**
 * Pass visible hull yaw in camera coordinates as bearing, or null for free look.
 * Orbit is this frame's requested rotation. All angles are in radians.
 * Apply delta to the camera and convert target back to hull space for steering.
 * Both thrust directions track the same axis. Free look yields a null target.
 */
export function vehicleSteering(options: {
  view: number;
  bearing: number | null;
  orbit: number;
  thrust: number;
  turn: number;
  follow: boolean;
  maxLead: number;
}): {delta: number; target: number | null};

/** Assisted orbit with damped coast after release. Bearing is render-only; never derived from camera delta. */
export function createVehicleFollow(options?: {
  settleEpsilon?: number;
  followTimeout?: number;
  discontinuity?: number;
  damping?: number;
}): {
  step(options: {
    view: number;
    bearing: number | null;
    orbit: number;
    thrust: number;
    turn: number;
    follow: boolean;
    maxLead: number;
    dt: number;
  }): {delta: number; target: number | null};
  reset(): void;
};

interface Binding {
  reset(): void;
  dispose(): void;
}
export function bindStick(element: HTMLElement, move: (x: number, y: number) => void, options?: {
  radius?: number;
  onCapture?(id: number | null): void;
}): Binding & {readonly active: boolean};

export function bindSceneInput(canvas: HTMLCanvasElement, options: {
  look(dx: number, dy: number, touch: boolean): void;
  zoom(delta: number): void;
  active?(): boolean;
  split?: boolean;
  mirror?(): boolean;
  /** Single-pointer release without drag, normalized from the canvas top left. */
  tap?(x: number, y: number): void;
  deadZone?: number;
  radius?: number;
  move?(x: number, y: number, originX?: number, originY?: number): void;
  hold?(held: boolean): void;
  unlock?(): void;
  recenter?(): void;
  onReset?(): void;
  lockOnPress?(): boolean;
  focus?: boolean;
  pinchScale?: number;
  wheel?(event: WheelEvent): number;
}): Binding & {keyboard(value: boolean): void; relativeLook(enabled: boolean): void};

export function bindSceneKeys<K extends string>(element: HTMLElement, options: {
  bindings: Record<K, string[]>;
  press?(action: K): void;
  lookKeys?: string[];
  relativeLook?(enabled: boolean): void;
}): Binding & {down(action: K): number};

export function readInputSettings<T extends {sensitivity: number}>(key: string, defaults: T, min: number, max: number): T;
export function writeInputSettings(key: string, values: object): void;
