/** Minimal structural GainNode used by createSound. */
export type SoundGainNode = {
  readonly gain: {
    value: number;
    setValueAtTime(value: number, startTime: number): unknown;
    exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  };
  connect(destination: never): unknown;
  disconnect(): void;
};

/** Minimal structural OscillatorNode used by createSound. */
export type SoundOscillatorNode = {
  readonly frequency: {value: number};
  onended: (() => void) | null;
  connect(destination: never): unknown;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
};

/** Minimal structural AudioBufferSourceNode used by createSound. */
export type SoundBufferSourceNode = {
  buffer: AudioBuffer | null;
  loop: boolean;
  onended: (() => void) | null;
  connect(destination: never): unknown;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
};

/** Minimal structural AudioContext accepted by createSound. */
export type SoundAudioContext = {
  readonly destination: unknown;
  readonly state: string;
  readonly currentTime: number;
  createGain(): SoundGainNode;
  createOscillator(): SoundOscillatorNode;
  createBufferSource(): SoundBufferSourceNode;
  resume?(): Promise<void> | void;
  suspend?(): Promise<void>;
  close?(): Promise<void>;
};

export type SoundOptions = {
  voiceLimit?: number;
  groups?: Record<string, number>;
  master?: number;
  AudioContext?: (new () => AudioContext) | (new () => SoundAudioContext);
};

export type SoundToneOptions = {
  group?: string;
};

export type SoundPlayOptions = {
  group?: string;
  loop?: boolean;
  when?: number;
};

/** WebAudio controller with group buses, voice limit, stacked pause reasons, and mute. */
export type Sound = {
  unlock(): Promise<boolean>;
  tone(hz: number, ms: number, options?: SoundToneOptions): boolean;
  play(buffer: AudioBuffer, options?: SoundPlayOptions): boolean;
  pause(reason: string): void;
  resume(reason: string): void;
  mute(value: boolean): boolean;
  volume(group: string, value?: number): number;
  dispose(): void;
  readonly active: number;
  readonly muted: boolean;
  readonly paused: boolean;
  readonly unlocked: boolean;
  readonly disposed: boolean;
  reasons(): string[];
};

export function createSound(options?: SoundOptions): Sound;
