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
export interface ResourceOptions<K,V> {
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
}
export function resourceStream<K,V>(options: ResourceOptions<K,V>): ResourceStream<K>;
export function resourceSwap<K,V>(options: ResourceOptions<K,V> & {externalResidency?: false}): {
  request(keys: Iterable<K>): {accepted: boolean; required: number};
  advance(now?: number): readonly K[];
  readonly pending: boolean;
  readonly stats: ResourceStream<K>["stats"];
  readonly pressure: ResourceStream<K>["pressure"];
  dispose(): void;
};
/** Pass the complete roster in priority order each frame. Keys have stable costs. */
export function outfitStream<K,V>(options: ResourceOptions<K,V> & {externalResidency?: false}): {
  advance<A>(roster: Iterable<readonly [A,readonly K[]]>, now?: number): {
    active: Map<A,readonly K[]>;
    blocked: Map<A,number>;
  };
  readonly stats: ResourceStream<K>["stats"];
  readonly pressure: ResourceStream<K>["pressure"];
  dispose(): void;
};
