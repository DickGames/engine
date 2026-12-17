/** Optional Chrome-trace timeline for frame cpu/gpu/physics/net/wasm debugging. */

export type TimelineOptions = {
  capacity?: number;
  clock?: () => number;
};

export type TimelineCategory =
  | 'cpu'
  | 'gpu'
  | 'physics'
  | 'net'
  | 'wasm'
  | 'counter'
  | (string & {});

export type TimelineArgs = {
  readonly [key: string]: unknown;
};

export type TimelineCompleteEvent = {
  name: string;
  cat: string;
  ph: 'X';
  ts: number;
  dur: number;
  pid: number;
  tid: number;
  args: TimelineArgs & {tick: number};
};

export type TimelineInstantEvent = {
  name: string;
  cat: string;
  ph: 'I';
  ts: number;
  pid: number;
  tid: number;
  args: TimelineArgs & {tick: number};
  s: 't';
};

export type TimelineCounterEvent = {
  name: string;
  cat: string;
  ph: 'C';
  ts: number;
  pid: number;
  tid: number;
  args: TimelineArgs & {tick: number};
};

export type TimelineEvent =
  | TimelineCompleteEvent
  | TimelineInstantEvent
  | TimelineCounterEvent;

export type TimelineExport = {
  traceEvents: TimelineEvent[];
};

export type Timeline = {
  enter(
    category: TimelineCategory,
    name: string,
    tick: number,
    args?: TimelineArgs | null,
  ): () => void;
  mark(
    category: TimelineCategory,
    name: string,
    tick: number,
    args?: TimelineArgs | null,
  ): void;
  exportTrace(): TimelineExport;
  clear(): void;
};

export function createTimeline(options?: TimelineOptions): Timeline;
export default createTimeline;
