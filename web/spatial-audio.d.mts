import type {Mixer, MixerBus, MixerBusOptions} from './2d/mixer.d.mts';

export type SpatialVec3 = readonly [number, number, number];

export type SpatialAudioContext = {
  readonly destination: unknown;
  readonly currentTime?: number;
  readonly listener?: SpatialListenerNode;
  createGain(): GainNode;
  createPanner(): PannerNode;
  createBufferSource(): AudioBufferSourceNode;
  createMediaElementSource?(
    media: HTMLMediaElement | SpatialMediaElement,
  ): MediaElementAudioSourceNode;
  suspend?(): Promise<void> | void;
  resume?(): Promise<void> | void;
};

export type SpatialListenerNode = {
  setPosition?(x: number, y: number, z: number): void;
  setOrientation?(
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number,
  ): void;
  positionX?: AudioParam;
  positionY?: AudioParam;
  positionZ?: AudioParam;
  forwardX?: AudioParam;
  forwardY?: AudioParam;
  forwardZ?: AudioParam;
  upX?: AudioParam;
  upY?: AudioParam;
  upZ?: AudioParam;
};

/**
 * Minimal media element surface for streaming via MediaElementSource.
 * Real `HTMLMediaElement` values satisfy this structurally.
 */
export type SpatialMediaElement = {
  currentTime: number;
  loop?: boolean;
  readyState?: number;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener?(
    type: string,
    listener: () => void,
    options?: {once?: boolean},
  ): void;
  removeEventListener?(type: string, listener: () => void): void;
};

/** Playable media accepted by {@link SpatialAudio.play}. */
export type SpatialPlaySource = AudioBuffer | HTMLMediaElement | SpatialMediaElement;

export type SpatialZone = {
  id: string;
  min: SpatialVec3;
  max: SpatialVec3;
  gain?: number;
};

export type SpatialAudioOptions = {
  mixer?: Mixer;
  voiceLimit?: number;
  zones?: readonly SpatialZone[];
};

export type SpatialPlayOptions = {
  priority?: number;
  loop?: boolean;
  position?: SpatialVec3;
  orientation?: SpatialVec3;
  refDistance?: number;
  maxDistance?: number;
  rolloffFactor?: number;
  distanceModel?: DistanceModelType | 'linear' | 'inverse' | 'exponential';
  panningModel?: PanningModelType | 'equalpower' | 'HRTF';
  gain?: number;
  offset?: number;
  /** When false, voice survives scene release. Default true. */
  scene?: boolean;
};

export type SpatialVoice = {
  stop(fadeMs?: number): void;
  pause(): void;
  resume(): void;
  seek(seconds: number): void;
  readonly busId: string;
  readonly priority: number;
  readonly pending: boolean;
};

export type SpatialAudio = {
  readonly mixer: Mixer;
  bus(id: string, options?: MixerBusOptions): MixerBus;
  listener(
    position: SpatialVec3,
    forward?: SpatialVec3,
    up?: SpatialVec3,
  ): void;
  zone(id: string, bounds?: Omit<SpatialZone, 'id'> | null): void;
  play(
    busId: string,
    source: SpatialPlaySource,
    options?: SpatialPlayOptions,
  ): SpatialVoice | null;
  pause(reason: string): void;
  resume(reason: string): void;
  scene(id: string | null): string | null;
  release(): void;
  stop(fadeMs?: number): void;
  dispose(): void;
  readonly active: number;
  readonly pending: number;
  readonly paused: boolean;
  readonly disposed: boolean;
  readonly sceneId: string | null;
  reasons(): string[];
};

export function createSpatialAudio(
  context: AudioContext | OfflineAudioContext | SpatialAudioContext,
  options?: SpatialAudioOptions,
): SpatialAudio;
