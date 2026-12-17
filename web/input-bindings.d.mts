export const inputActions: readonly string[];
export const availableControls: {
  keyboard: string[];
  gamepad: string[];
};

export type DeviceBindings = {
  keyboard: string[];
  gamepad: string[];
};
export type ActionMap = Record<string, DeviceBindings>;

export type PlayerSample = {
  x: number;
  z: number;
  interact: boolean;
  restart: boolean;
} & Record<string, number | boolean>;

export type PlayerInput = {
  getBindings(): ActionMap;
  setBinding(name: string, device: 'keyboard' | 'gamepad', values: string[]): void;
  resetBindings(): void;
  clear(): void;
  key(code: string, down: boolean): boolean;
  action(name: string, down: boolean): void;
  sample(pad?: {
    axes?: ArrayLike<number>;
    buttons?: ArrayLike<{pressed?: boolean} | null | undefined>;
  } | null): PlayerSample;
  bindLifecycle(options?: {
    focus?: EventTarget | null;
    page?: (EventTarget & {hidden?: boolean}) | null;
    gamepad?: EventTarget | null;
  }): {dispose(): void};
};

export function createPlayerInput(
  saveKey: string,
  storage: () => Pick<Storage, 'getItem' | 'setItem'>,
  options?: {
    defaults?: ActionMap;
    pulse?: readonly string[];
  },
): PlayerInput;

export function mountBindingEditor(parent: HTMLElement, input: PlayerInput): void;
export function bindPlayerInputLifecycle(
  input: PlayerInput,
  targets?: Parameters<PlayerInput['bindLifecycle']>[0],
): ReturnType<PlayerInput['bindLifecycle']>;
