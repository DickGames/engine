export class AssetAbandonedError extends Error {
  readonly key: unknown;
  constructor(key: unknown);
}

export class AssetDisposedError extends Error {
  constructor();
}

export interface ExternalResource {
  readonly blob: Blob | null;
  readonly bitmap: ImageBitmap | null;
  readonly audio: unknown;
  readonly url: string | null;
  readonly bytes: number;
  readonly released: boolean;
  release(): void;
}

export interface AssetScope<K, V> {
  readonly abandoned: boolean;
  load(key: K): Promise<V>;
  retain(key: K): V;
  release(key: K): void;
  unload(): void;
}

export interface ResourceCacheStats {
  readonly bytes: number;
  readonly resident: number;
  readonly inflight: number;
  readonly byteLimit: number;
}

export interface ResourceCache<K, V> {
  scope(): AssetScope<K, V>;
  readonly stats: ResourceCacheStats;
  dispose(): void;
}

export function createExternalResource(options?: {
  blob?: Blob | null;
  bitmap?: ImageBitmap | null;
  audio?: unknown;
  url?: string | null;
  bytes?: number | null;
  createObjectURL?(blob: Blob): string;
  revokeObjectURL?(url: string): void;
}): ExternalResource;

export function createAssetCache<K = string, V = unknown>(options: {
  load(key: K, signal: AbortSignal, attempt: number): PromiseLike<V> | V;
  dispose?(key: K, value: V): void;
  bytes?(key: K, value: V): number;
  byteLimit?: number;
  onError?(key: K, error: unknown): void;
  retryMs?: number;
  clock?(): number;
}): ResourceCache<K, V>;
