/** Camera/audio cinematic track for Mauri 2D/3D. */

export type SequencePosition = readonly number[];

export type SequenceKey = {
  readonly time: number;
  readonly position: SequencePosition;
  readonly zoom: number;
  readonly gain: number;
};

export type SequenceEvent = {
  readonly time: number;
  readonly id: string;
};

export type SequenceInput = {
  readonly keys: readonly SequenceKey[];
  readonly events?: readonly SequenceEvent[];
};

export type SequencePose = {
  readonly position: number[];
  readonly zoom: number;
  readonly gain: number;
};

export type SequenceSample = SequencePose & {
  readonly events: string[];
};

export type Sequence = {
  seek(time: number): SequencePose;
  advance(dt: number): SequenceSample;
  cancel(): SequencePose;
};

export function createSequence(input: SequenceInput): Sequence;

export default createSequence;
