export class AssetDisposedError extends Error {
  constructor();
}

export class AssetStaleError extends Error {
  readonly key: unknown;
  constructor(key: unknown);
}

export interface AssetHandle<K, V> {
  readonly key: K;
  readonly value: V;
  readonly revision: number;
  release(): void;
}

export interface AssetPreload<V> extends PromiseLike<V[]> {
  readonly ready: Promise<V[]>;
  commit(): Promise<V[]>;
  rollback(): Promise<void>;
  readonly rolledBack: boolean;
  readonly settled: boolean;
}

export interface AssetCacheStats {
  readonly bytes: number;
  readonly resident: number;
  readonly inflight: number;
  readonly byteLimit: number;
}

export interface AssetCache<K, V> {
  retain(key: K): Promise<AssetHandle<K, V>>;
  reload(key: K): Promise<{key: K; value: V; revision: number}>;
  preload(keys: readonly K[]): AssetPreload<V>;
  get(key: K): V | undefined;
  revision(key: K): number;
  readonly stats: AssetCacheStats;
  dispose(): void;
}

export function createAssetCache<K = string, V = unknown>(options: {
  load(key: K, signal: AbortSignal, revision: number): PromiseLike<V> | V;
  dispose?(key: K, value: V): void;
  bytes?(key: K, value: V): number;
  byteLimit?: number;
  clock?(): number;
}): AssetCache<K, V>;

export default createAssetCache;
