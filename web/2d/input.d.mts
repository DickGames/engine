type SafeInsets = {top?: number; right?: number; bottom?: number; left?: number};

type Viewport = {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly bufferWidth: number;
  readonly bufferHeight: number;
  readonly safe: {top: number; right: number; bottom: number; left: number};
  setVirtual(nextW: number, nextH: number): void;
  setSafe(next?: SafeInsets): void;
  resize(nextCssW: number, nextCssH: number, nextDpr?: number): void;
  clientToVirtual(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
  ): {x: number; y: number; inside: boolean};
  virtualToClient(
    x: number,
    y: number,
    originLeft?: number,
    originTop?: number,
  ): {x: number; y: number};
};

type FocusScopes = {
  readonly size: number;
  readonly top: string | null;
  push(id: string): string;
  pop(id?: string): string | null;
  remove(id: string): string | null;
  allows(id: string): boolean;
  clear(): void;
};

type ActionBindings = Record<
  string,
  {
    keyboard?: readonly string[];
    keys?: readonly string[];
    gamepad?: readonly (number | string)[];
    buttons?: readonly (number | string)[];
  }
>;

type Actions = {
  readonly names: string[];
  key(code: string, down: boolean): boolean;
  poll(pads?: ArrayLike<Gamepad | null> | null): Record<string, 0 | 1>;
  down(name: string): 0 | 1;
  pressed(): string[];
  sample(): Record<string, 0 | 1>;
  clear(): void;
};

type PointerLoc = {
  clientX: number;
  clientY: number;
  x: number;
  y: number;
  inside: boolean;
};

type PointerInfo = PointerLoc & {
  id: number;
  pointerType: string;
  button: number;
  count: number;
  reason?: string;
};

type PointerBinder = {
  readonly size: number;
  readonly pointers: Array<{id: number} & PointerLoc>;
  reset(): void;
  dispose(): void;
};

type PointerOptions = {
  viewport?: Viewport | null;
  focus?: FocusScopes | null;
  scope?: string | null;
  capture?: boolean;
  onDown?: (info: PointerInfo) => void;
  onMove?: (info: PointerInfo) => void;
  onUp?: (info: PointerInfo) => void;
  onCancel?: (info: PointerInfo) => void;
  onReset?: () => void;
  active?: () => boolean;
};

/** Letterboxed virtual resolution → CSS client mapping with DPR and safe insets. */
export function createViewport(options: {
  width: number;
  height: number;
  dpr?: number;
  safe?: SafeInsets;
}): Viewport;

/** LIFO focus stack: only the top scope accepts gameplay actions. */
export function createFocusScopes(): FocusScopes;

/**
 * Named digital/analog actions from keyboard codes and standard gamepad controls.
 * bindings: { jump: { keyboard: ['Space'], gamepad: [0] | ['Button0','Axis0+'] } }
 */
export function createActions(
  bindings?: ActionBindings,
  options?: {deadzone?: number},
): Actions;

/**
 * Multi-touch pointer binder with capture, cancel, focus gating, and viewport mapping.
 * Emits virtual coordinates when a viewport is provided.
 */
export function bindPointers(
  element: HTMLElement,
  options?: PointerOptions,
): PointerBinder;

/**
 * Convenience wiring: actions + optional pointer stream under one focus scope.
 * Host still owns the frame loop and calls actions.poll(navigator.getGamepads?.()).
 */
export function createInput(
  element?: HTMLElement | null,
  options?: PointerOptions & {
    bindings?: ActionBindings;
    deadzone?: number;
    focus?: FocusScopes;
  },
): {
  actions: Actions;
  focus: FocusScopes;
  viewport: Viewport | null;
  pointers: PointerBinder | null;
  dispose(): void;
};
