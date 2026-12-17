export type MaterialUniformType = 'float' | 'vec2' | 'color' | 'sampler2D';

export type MaterialColor =
  | readonly [number, number, number]
  | readonly [number, number, number, number];

export type MaterialSampler = {
  texture: WebGLTexture;
  unit: number;
};

export type MaterialUniformValue =
  | number
  | readonly [number, number]
  | MaterialColor
  | MaterialSampler;

export type MaterialPassOptions = {
  uniforms?: {readonly [name: string]: MaterialUniformType};
  inputUniform?: string;
  inputUnit?: number;
};

export type MaterialDrawParams = {
  input: WebGLTexture;
  output?: WebGLFramebuffer | null;
  width: number;
  height: number;
  uniforms?: {readonly [name: string]: MaterialUniformValue};
};

export type MaterialFramebuffer = {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
  dispose(): void;
};

export type MaterialPass = {
  draw(params: MaterialDrawParams): void;
  dispose(): void;
};

export function createMaterialFramebuffer(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): MaterialFramebuffer;

export function createMaterialPass(
  gl: WebGL2RenderingContext,
  fragmentSource: string,
  options?: MaterialPassOptions,
): MaterialPass;

/** Fixed renderer targets for material capability inspection and variant resolve. */
export type MaterialBackend = 'canvas2d' | 'webgl2' | 'webgpu';

/**
 * Effects grounded in current web/2d modules (sprite draw/tint, WebGL2 fragment
 * pass, lit-pass, Canvas2D visibility lights, CPU normal-light / color matrix).
 */
export type MaterialEffect =
  | 'spriteDraw'
  | 'spriteTint'
  | 'customFragment'
  | 'materialFramebuffer'
  | 'litPass'
  | 'visibilityLights'
  | 'normalLight'
  | 'colorMatrix'
  | 'heightfieldNormals';

export type MaterialEffectFlags = {readonly [K in MaterialEffect]: boolean};

export type MaterialCapabilityMatrix = {
  readonly canvas2d: MaterialEffectFlags;
  readonly webgl2: MaterialEffectFlags;
  readonly webgpu: MaterialEffectFlags;
};

export type MaterialCapabilityInspection = {
  readonly backend: MaterialBackend;
  readonly effects: MaterialEffectFlags;
  readonly supported: readonly MaterialEffect[];
  readonly unsupported: readonly MaterialEffect[];
};

export type MaterialVariantRun = (...args: unknown[]) => unknown;

export type MaterialVariantImplementations = {
  canvas2d?: MaterialVariantRun;
  webgl2?: MaterialVariantRun;
  webgpu?: MaterialVariantRun;
};

export type MaterialVariant = {
  effect: MaterialEffect;
  /** Optional author callables keyed by backend. Unused backends may be omitted. */
  implementations?: MaterialVariantImplementations;
  /** Explicit fallback (e.g. unmodified sprite draw). Required; never silent. */
  fallback: MaterialVariantRun;
  /**
   * When true, unsupported effects or missing author impl throw instead of
   * running fallback. Default false.
   */
  refuseUnsupported?: boolean;
};

export type MaterialVariantResolution = {
  readonly backend: MaterialBackend;
  readonly effect: MaterialEffect;
  readonly mode: 'implementation' | 'fallback';
  /** Null when mode is implementation; otherwise the exact refusal/fallback reason. */
  readonly reason: string | null;
  readonly run: MaterialVariantRun;
};

export type WebGL2MaterialImplementation = {
  draw(params: MaterialDrawParams): void;
  dispose(): void;
};

export declare const MATERIAL_BACKENDS: readonly MaterialBackend[];
export declare const MATERIAL_EFFECTS: readonly MaterialEffect[];
export declare const MATERIAL_CAPABILITIES: MaterialCapabilityMatrix;

export function getMaterialCapabilityMatrix(): MaterialCapabilityMatrix;

export function inspectMaterialCapabilities(
  backend: MaterialBackend,
): MaterialCapabilityInspection;

export function materialEffectSupported(
  backend: MaterialBackend,
  effect: MaterialEffect,
): boolean;

/** WebGL2 customFragment impl via createMaterialPass. */
export function createWebGL2MaterialImplementation(
  gl: WebGL2RenderingContext,
  fragmentSource: string,
  options?: MaterialPassOptions,
): WebGL2MaterialImplementation;

/**
 * Resolve for one fixed backend. Never switches renderer.
 * Prefer author implementation when the effect is supported and supplied;
 * otherwise run explicit fallback and set reason, or throw if refuseUnsupported.
 */
export function resolveMaterialVariant(
  variant: MaterialVariant,
  backend: MaterialBackend,
): MaterialVariantResolution;
