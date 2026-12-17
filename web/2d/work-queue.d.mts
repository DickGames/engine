/** Optional worker job queue: one inflight transfer, bounded outstanding, revision invalidation. */

export type WorkQueueWorker = {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate?(): void;
  onmessage: ((event: {data?: WorkQueueReply}) => void) | null;
  onerror: ((event: {message?: string}) => void) | null;
  onmessageerror: ((event?: unknown) => void) | null;
};

export type WorkQueueReply = {
  id?: number;
  revision?: number;
  buffer?: ArrayBuffer;
  error?: unknown;
};

export type WorkQueueOptions = {
  limit?: number;
};

export type WorkQueue = {
  submit(revision: number, buffer: ArrayBuffer): Promise<ArrayBuffer>;
  invalidate(nextMin: number): void;
  dispose(): void;
};

export function createWorkQueue(
  worker: WorkQueueWorker,
  options?: WorkQueueOptions,
): WorkQueue;

export default createWorkQueue;
