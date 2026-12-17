/** Deferred topic bus: emit queues; flush delivers by priority then insertion. */

export type SignalPayload = null | boolean | number | string | SignalPayload[] | {
  readonly [key: string]: SignalPayload;
};

export type SignalSubscribeOptions = {
  once?: boolean;
  priority?: number;
};

export type SignalDiagnostic = {
  topic: string;
  owner: string;
  message: string;
};

export type SignalPending = {
  topic: string;
  payload: SignalPayload;
};

export type SignalSubscriber = {
  topic: string;
  owner: string;
  once: boolean;
  priority: number;
};

export type SignalInspect = {
  flushing: boolean;
  pending: SignalPending[];
  subscribers: SignalSubscriber[];
  diagnostics: SignalDiagnostic[];
};

export type Signals = {
  subscribe(
    topic: string,
    owner: string,
    fn: (payload: SignalPayload) => void,
    options?: SignalSubscribeOptions,
  ): () => void;
  emit(topic: string, payload: SignalPayload): void;
  flush(): SignalDiagnostic[];
  removeOwner(owner: string): void;
  inspect(): SignalInspect;
};

export function createSignals(): Signals;

export default createSignals;
