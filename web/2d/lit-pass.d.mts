/** Portable 2D lighting pass shaders and packing for WebGPU / WebGL2. */

export const litWGSL: string;
export const litGLSL: string;

export type LitLight = {
  x: number;
  y: number;
  radius: number;
  power: number;
};

export type LitSpec = {
  ambient?: readonly [number, number, number];
  lights?: readonly LitLight[];
};

export function packLights(spec: LitSpec): Float32Array;

export type LitGpuBuffer = {
  destroy(): void;
};

export type LitGpuDevice = {
  createShaderModule(descriptor: { code: string }): unknown;
  createBuffer(descriptor: { size: number; usage: number }): LitGpuBuffer;
  createSampler(descriptor: object): unknown;
  createBindGroup(descriptor: object): unknown;
  createRenderPipeline?(descriptor: object): {
    getBindGroupLayout(index: number): unknown;
  };
  createRenderPipelineAsync?(descriptor: object): Promise<{
    getBindGroupLayout(index: number): unknown;
  }>;
  readonly queue: {
    writeBuffer(
      buffer: LitGpuBuffer,
      bufferOffset: number,
      data: BufferSource,
      dataOffset?: number,
      size?: number,
    ): void;
  };
};

export type LitRenderPass = {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, bindGroup: unknown): void;
  draw(vertexCount: number): void;
  end(): void;
};

export type LitCommandEncoder = {
  beginRenderPass(descriptor: object): LitRenderPass;
};

export type LitPass = {
  draw(
    encoder: LitCommandEncoder,
    inputView: object,
    outputView: object,
    packed: Float32Array,
    timestampWrites?: object,
  ): void;
  dispose(): void;
};

export function createLitPass(
  device: LitGpuDevice,
  format: string,
): Promise<LitPass>;

export type LitGLTarget = {
  input: WebGLTexture;
  output?: WebGLFramebuffer | null;
  width: number;
  height: number;
};

export type LitMaterialPass = {
  draw(params: LitGLTarget): void;
  dispose(): void;
  program?: WebGLProgram;
};

export type LitGL = {
  draw(target: LitGLTarget, packed: Float32Array): void;
  dispose(): void;
};

export function createLitGL(
  gl: WebGL2RenderingContext,
  createMaterialPass: (
    gl: WebGL2RenderingContext,
    fragmentSource: string,
  ) => LitMaterialPass,
): LitGL;
