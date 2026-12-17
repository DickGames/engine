export type AnimationPoseScalar = number | string | boolean | null;

export type AnimationPose = Record<string, AnimationPoseScalar>;

export type AnimationKeyframe = {
  time: number;
  values: Record<string, AnimationPoseScalar>;
};

export type AnimationClipEvent = {
  time: number;
  name: string;
};

export type AnimationClipDef = {
  duration: number;
  loop?: boolean;
  keys?: readonly AnimationKeyframe[];
  events?: readonly AnimationClipEvent[];
};

export type AnimationClips = Record<string, AnimationClipDef>;

export type AnimationAdvanceResult = {
  pose: AnimationPose;
  events: string[];
  state: string;
  ended: boolean;
};

export type AnimationGraph = {
  play(name: string, blendMs?: number): void;
  advance(dtMs: number): AnimationAdvanceResult;
  sample(): AnimationPose;
  seek(timeMs: number): void;
  pause(): void;
  resume(): void;
  readonly state: string;
  readonly ended: boolean;
  readonly paused: boolean;
};

export function createAnimationGraph(
  clips: AnimationClips,
  initial: string,
): AnimationGraph;