/** Group slot queue + 2D formation anchors for Mauri 2D/3D. */

export type CoordinationPoint2 = readonly [number, number];

export type QueueAcquireInput = {
  readonly id: string;
  readonly slots?: number;
  readonly now: number;
  readonly leaseMs?: number;
  readonly waitMs?: number;
};

export type QueueAcquireOk = {
  readonly ok: true;
  readonly token: string;
  readonly slots: number;
  readonly leaseUntil: number | null;
};

export type QueueAcquireQueued = {
  readonly ok: false;
  readonly queued: true;
  readonly position: number;
  readonly waiterSeq: number;
};

export type QueueAcquireRejected = {
  readonly ok: false;
  readonly queued: false;
  readonly reason: 'timeout';
};

export type QueueAcquireResult = QueueAcquireOk | QueueAcquireQueued | QueueAcquireRejected;

export type QueueTryAcquireBusy = {
  readonly ok: false;
  readonly queued: boolean;
  readonly reason: 'busy' | 'insufficient';
};

export type QueueTryAcquireResult = QueueAcquireOk | QueueTryAcquireBusy;

export type QueueGrantEvent = {
  readonly token: string;
  readonly id: string;
  readonly slots: number;
  readonly leaseUntil: number | null;
  readonly seq: number;
  readonly waiterSeq: number;
};

export type QueueReleaseResult = {
  readonly token: string;
  readonly id: string;
  readonly slots: number;
  readonly granted: readonly QueueGrantEvent[];
};

export type QueueExpiredHold = {
  readonly token: string;
  readonly id: string;
  readonly slots: number;
};

export type QueueTimedOutWaiter = {
  readonly id: string;
  readonly waiterSeq: number;
};

export type QueueTickResult = {
  readonly expired: readonly QueueExpiredHold[];
  readonly timedOut: readonly QueueTimedOutWaiter[];
  readonly granted: readonly QueueGrantEvent[];
};

export type QueueHoldSnapshot = {
  readonly token: string;
  readonly id: string;
  readonly slots: number;
  readonly leaseUntil: number | null;
  readonly seq: number;
};

export type QueueWaiterSnapshot = {
  readonly id: string;
  readonly slots: number;
  readonly enqueuedAt: number;
  readonly waitUntil: number | null;
  readonly leaseMs: number | null;
  readonly seq: number;
};

export type QueueSnapshot = {
  readonly capacity: number;
  readonly used: number;
  readonly nextSeq: number;
  readonly holds: readonly QueueHoldSnapshot[];
  readonly waiters: readonly QueueWaiterSnapshot[];
};

export type Queue = {
  capacity(): number;
  used(): number;
  available(): number;
  acquire(input: QueueAcquireInput): QueueAcquireResult;
  tryAcquire(input: Omit<QueueAcquireInput, 'waitMs'>): QueueTryAcquireResult;
  release(token: string, now?: number): QueueReleaseResult;
  cancel(waiterSeq: number): boolean;
  tick(now: number): QueueTickResult;
  snapshot(): QueueSnapshot;
  restore(snapshot: QueueSnapshot): QueueSnapshot;
};

export function createQueue(capacity: number): Queue;

export function formationSlots(
  leader: CoordinationPoint2,
  heading: CoordinationPoint2,
  count: number,
  spacing: number,
): readonly CoordinationPoint2[];

export default createQueue;