export type MixerAudioContext = AudioContext | OfflineAudioContext;

export type MixerOptions = {
  voiceLimit?: number;
};

export type MixerBiquadFilterOptions = {
  type?: BiquadFilterType;
  frequency?: number;
  Q?: number;
};

export type MixerCompressorOptions = {
  threshold?: number;
  knee?: number;
  ratio?: number;
  attack?: number;
  release?: number;
};

export type MixerBusOptions = {
  gain?: number;
  filter?: MixerBiquadFilterOptions | false;
  compressor?: MixerCompressorOptions | boolean | false;
};

export type MixerBus = {
  readonly id: string;
  readonly input: GainNode;
  readonly gain: GainNode;
  readonly filter: BiquadFilterNode | null;
  readonly compressor: DynamicsCompressorNode | null;
};

export type MixerPlayOptions = {
  priority?: number;
  fadeMs?: number;
  radius?: number;
  x?: number;
  y?: number;
  loop?: boolean;
};

export type MixerVoice = {
  stop(fadeMs?: number): void;
  readonly priority: number;
};

export type Mixer = {
  bus(id: string, options?: MixerBusOptions): MixerBus;
  listener(x: number, y: number): void;
  play(
    busId: string,
    buffer: AudioBuffer,
    options?: MixerPlayOptions,
  ): MixerVoice | null;
  stop(fadeMs?: number): void;
  dispose(): void;
  readonly active: number;
  readonly disposed: boolean;
};

export function createMixer(context: MixerAudioContext, options?: MixerOptions): Mixer;