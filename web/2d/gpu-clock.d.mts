/** Optional WebGPU pass timestamps via timestamp-query. */

export type GpuClockTimestampWrites = {
  querySet: object;
  beginningOfPassWriteIndex: number;
  endOfPassWriteIndex: number;
};

export type GpuClockEncoder = {
  resolveQuerySet(
    querySet: object,
    firstQuery: number,
    queryCount: number,
    destination: object,
    destinationOffset: number,
  ): void;
  copyBufferToBuffer(
    source: object,
    sourceOffset: number,
    destination: object,
    destinationOffset: number,
    size: number,
  ): void;
};

export type GpuClock = {
  readonly supported: boolean;
  begin(): GpuClockTimestampWrites | undefined;
  resolve(encoder: GpuClockEncoder): void;
  read(): Promise<number | null>;
  dispose(): void;
};

export type GpuClockDevice = {
  features?: {has(name: string): boolean};
  createQuerySet?(descriptor: {
    type: string;
    count: number;
  }): object | null;
  createBuffer?(descriptor: {size: number; usage: number}): object | null;
};

export function createGpuClock(
  device?: GpuClockDevice | null,
): GpuClock;
export default createGpuClock;
