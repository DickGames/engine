export type EaseFn = (t: number) => number;
export type MarkerPair = [ms: number, name: string];
export type MarkerEvent = {name: string; time: number};
export type EndEvent = {reason: 'complete' | 'cancel' | 'skip'};
export type AdvanceSample = {active: boolean; time: number; duration: number};

export type TweenTrack = {
  kind: 'tween';
  duration: number;
  onUpdate: (eased: number, t: number, localMs: number) => void;
  ease: EaseFn;
  markers: MarkerPair[];
};

export type ClipTrack = {
  kind: 'clip';
  duration: number;
  frames: readonly unknown[];
  durations: number[];
  onFrame: (index: number, frame: unknown, localMs: number) => void;
  markers: MarkerPair[];
};

export type MarkTrack = {
  kind: 'mark';
  name: string;
  duration: 0;
  markers: MarkerPair[];
};

export type SeqTrack = {
  kind: 'seq';
  children: MotionTrack[];
  duration: number;
  markers: MarkerPair[];
};

export type ParTrack = {
  kind: 'par';
  children: MotionTrack[];
  duration: number;
  markers: MarkerPair[];
};

export type MotionTrack = TweenTrack | ClipTrack | MarkTrack | SeqTrack | ParTrack;

export type PlayerOptions = {
  onEnd?: ((event: EndEvent) => void) | null;
  onMarker?: ((event: MarkerEvent) => void) | null;
  speed?: number;
};

export type Player = {
  readonly active: boolean;
  readonly time: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly finished: boolean;
  readonly cancelled: boolean;
  readonly skipped: boolean;
  pause(): void;
  resume(): void;
  seek(ms: number): void;
  cancel(): void;
  skip(): void;
  /** Advance with host clock timestamp in ms. */
  advance(now: number): AdvanceSample;
};

export function linear(t: number): number;
export function easeInOutQuad(t: number): number;

export function tween(
  durationMs: number,
  onUpdate: (eased: number, t: number, localMs: number) => void,
  ease?: EaseFn,
): TweenTrack;

export function props(
  durationMs: number,
  values: Record<string, [from: number, to: number]>,
  target: Record<string, number>,
  ease?: EaseFn,
): TweenTrack;

export function spriteClip(
  frames: readonly unknown[],
  frameMs: number | readonly number[],
  onFrame: (index: number, frame: unknown, localMs: number) => void,
): ClipTrack;

export function mark(name: string): MarkTrack;

export function markers<T extends MotionTrack>(track: T, list: MarkerPair[]): T;

export function seq(...tracks: MotionTrack[]): SeqTrack;
export function par(...tracks: MotionTrack[]): ParTrack;

export function createPlayer(track: MotionTrack, options?: PlayerOptions): Player;
