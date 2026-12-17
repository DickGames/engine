/** Pure 2D forces for Mauri gameplay: fluid box, angle servo, Verlet rope. */

export type Vec2 = {
  readonly x: number;
  readonly y: number;
};

export type FluidParams = {
  readonly surfaceY: number;
  readonly density: number;
  readonly gravity: number;
  readonly linearDrag: number;
};

export type SubmergedBox = {
  readonly cx: number;
  readonly cy: number;
  readonly halfW: number;
  readonly halfH: number;
  readonly vx: number;
  readonly vy: number;
};

export type SubmergedBoxForces = {
  readonly fx: number;
  readonly fy: number;
  readonly submerged: number;
};

export type AngleServoState = {
  readonly angle: number;
  readonly angularVelocity: number;
};

export type AngleServoParams = {
  readonly target: number;
  readonly stiffness: number;
  readonly damping?: number;
  readonly maxTorque: number;
};

export type AngleServoTorque = {
  readonly torque: number;
  readonly error: number;
};

export type RopeParticle = {
  readonly x: number;
  readonly y: number;
  readonly px: number;
  readonly py: number;
};

export type RopeSpec = {
  readonly anchorA: Vec2;
  readonly anchorB: Vec2;
  readonly segments: number;
  readonly gravity: number;
  /** Total rest length; must be >= endpoint span. Default: span (taut). */
  readonly length?: number;
  readonly restitution?: number;
  readonly iterations?: number;
};

export type RopeState = {
  readonly anchorA: Vec2;
  readonly anchorB: Vec2;
  readonly restLen: number;
  readonly gravity: number;
  readonly restitution: number;
  readonly iterations: number;
  readonly particles: readonly RopeParticle[];
};

export declare function wrapAngle(angle: number): number;

export declare function submergedBoxForces(
  fluid: FluidParams,
  box: SubmergedBox,
): SubmergedBoxForces;

export declare function angleServoTorque(
  state: AngleServoState,
  params: AngleServoParams,
): AngleServoTorque;

export declare function ropeInitial(spec: RopeSpec): RopeState;

export declare function ropeStep(state: RopeState, dt: number): RopeState;

export declare function ropeTension(state: RopeState): number;

declare const forces: {
  readonly wrapAngle: typeof wrapAngle;
  readonly submergedBoxForces: typeof submergedBoxForces;
  readonly angleServoTorque: typeof angleServoTorque;
  readonly ropeInitial: typeof ropeInitial;
  readonly ropeStep: typeof ropeStep;
  readonly ropeTension: typeof ropeTension;
};

export default forces;
