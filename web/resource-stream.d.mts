export interface ResourceStream<K> {
  update(keys: Iterable<K>, now?: number, urgent?: ReadonlySet<K>): void;
  forget(key: K): void;
  dispose(): void;
  readonly pressure: {
    inFlight: number; transfers: number; staged: number; stagedCost: number;
    blockedTransfer?: K; oversizedTransfer?: K; installElapsed: number; installOverrun: number;
  };
  readonly stats: {cost: number; resident: number; pending: number};
}
export function resourceStream<K, V>(options: {
  load(key: K, signal: AbortSignal): Promise<V>;
  install(key: K, value: V): void | boolean;
  claim?(): boolean;
  unload?(key: K): void;
  /** Release a decoded result that never transferred ownership to install. */
  discard?(key: K, value: V): void;
  onError?(key: K, error: unknown): void;
  cost?(key: K): number;
  budget?: number;
  transferSize?(key: K): number;
  transferBudget?: number;
  installMs?: number;
  externalResidency?: boolean;
  idleMs?: number;
  retryMs?: number;
  timeoutMs?: number;
  limit?: number;
  installs?: number;
  clock?(): number;
}): ResourceStream<K>;
