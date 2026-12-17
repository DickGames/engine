/** Timeline director for camera paths, mixer buses, subtitles, and once markers. */

export type DirectionMode = 'vehicle' | 'group' | 'cut';

export type DirectionBus = 'music' | 'dialogue' | 'sfx';

export type DirectionStatus = 'idle' | 'playing' | 'paused' | 'done';

export type DirectionPosition = readonly number[];

export type DirectionCamera = {
  readonly mode: DirectionMode;
  readonly position: DirectionPosition;
  readonly zoom: number;
  readonly target?: string;
};

export type DirectionGains = {
  readonly music: number;
  readonly dialogue: number;
  readonly sfx: number;
};

export type DirectionKey = {
  readonly time: number;
  readonly mode: DirectionMode;
  readonly position: DirectionPosition;
  readonly zoom?: number;
  readonly target?: string;
};

export type DirectionDuck = {
  readonly time: number;
  readonly until: number;
  readonly bus: DirectionBus;
  readonly gain: number;
};

export type DirectionSubtitle = {
  readonly time: number;
  readonly until: number;
  readonly id: string;
  readonly text: string;
};

export type DirectionMarker = {
  readonly time: number;
  readonly id: string;
};

export type DirectionShotInput = {
  readonly id: string;
  readonly keys: readonly DirectionKey[];
  readonly ducks?: readonly DirectionDuck[];
  readonly subtitles?: readonly DirectionSubtitle[];
  readonly markers?: readonly DirectionMarker[];
};

export type DirectionSubtitleView = {
  readonly id: string;
  readonly text: string;
};

export type DirectionSample = {
  readonly time: number;
  readonly status: DirectionStatus;
  readonly controls: boolean;
  readonly camera: {
    mode: DirectionMode;
    position: number[];
    zoom: number;
    target?: string;
  };
  readonly gains: {
    music: number;
    dialogue: number;
    sfx: number;
  };
  readonly subtitles: DirectionSubtitleView[];
  readonly markers: string[];
};

export type DirectionPreShot = {
  readonly controls: boolean;
  readonly camera: {
    mode: DirectionMode;
    position: number[];
    zoom: number;
    target?: string;
  };
  readonly gains: {
    music: number;
    dialogue: number;
    sfx: number;
  };
};

export type DirectionShotSnapshot = {
  readonly id: string;
  readonly keys: DirectionKey[];
  readonly ducks: DirectionDuck[];
  readonly subtitles: DirectionSubtitle[];
  readonly markers: DirectionMarker[];
  readonly end: number;
};

export type DirectionSnapshot = {
  readonly version: 1;
  readonly time: number;
  readonly paused: boolean;
  readonly controls: boolean;
  readonly camera: {
    mode: DirectionMode;
    position: number[];
    zoom: number;
    target?: string;
  };
  readonly gains: {
    music: number;
    dialogue: number;
    sfx: number;
  };
  readonly fired: string[];
  readonly shot: DirectionShotSnapshot | null;
  readonly preShot: DirectionPreShot | null;
};

export type DirectionOptions = {
  readonly controls?: boolean;
  readonly camera?: DirectionCamera;
  readonly gains?: DirectionGains;
};

export type Direction = {
  play(shot: DirectionShotInput): DirectionSample;
  seek(time: number): DirectionSample;
  advance(dt: number): DirectionSample;
  pause(): DirectionSample;
  resume(): DirectionSample;
  interrupt(): DirectionSample;
  setControls(value: boolean): DirectionSample;
  setCamera(camera: DirectionCamera): DirectionSample;
  setGains(gains: DirectionGains): DirectionSample;
  sample(): DirectionSample;
  snapshot(): DirectionSnapshot;
  restore(snapshot: DirectionSnapshot): DirectionSnapshot;
};

export function createDirection(options?: DirectionOptions): Direction;

export default createDirection;
