export type AcousticsAudioContext = AudioContext | OfflineAudioContext;

export type AcousticsZone = {
  x: number;
  y: number;
  radius: number;
  duration?: number;
  decay?: number;
  wet?: number;
  seed?: number;
};

export type AcousticsBiquadFilterOptions = {
  type?: BiquadFilterType;
  frequency?: number;
  Q?: number;
};

export type AcousticsCompressorOptions = {
  threshold?: number;
  knee?: number;
  ratio?: number;
  attack?: number;
  release?: number;
};

export type AcousticsOptions = {
  zones: readonly AcousticsZone[];
  filter?: AcousticsBiquadFilterOptions | false;
  compressor?: AcousticsCompressorOptions | false;
  dry?: number;
  fade?: number;
};

export type AcousticsZonesInput = readonly AcousticsZone[] | AcousticsOptions;

export type Acoustics = {
  readonly input: GainNode;
  listener(x: number, y: number): void;
  dispose(): void;
};

export function createAcoustics(
  context: AcousticsAudioContext,
  zones: AcousticsZonesInput,
): Acoustics;