/** Optional WASM cost-field bridge. Packet LE ABI over reserved linear memory. */

export type FieldWasmExports = {
  memory: WebAssembly.Memory;
  reserve(len: number): number;
  compute(len: number): number;
};

export type FieldStats = {
  calls: number;
  copyBytes: number;
};

export type FieldBridge = {
  field(
    width: number,
    height: number,
    from: number,
    costs: Uint8Array,
  ): Uint32Array;
  readonly stats: FieldStats;
};

export function bindField(exports: FieldWasmExports): FieldBridge;

export function createWasmField(bytes: BufferSource): Promise<FieldBridge>;
