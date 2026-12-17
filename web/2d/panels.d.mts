export type PanelRect =
  | {
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | readonly [number, number, number, number];

export type NineSliceSource =
  | {
      readonly u: number;
      readonly v: number;
      readonly uw: number;
      readonly vh: number;
    }
  | readonly [number, number, number, number];

export type NineSliceBorders =
  | {
      readonly left?: number;
      readonly right?: number;
      readonly top?: number;
      readonly bottom?: number;
    }
  | readonly [number?, number?, number?, number?];

export type NineSliceOptions = {
  opacity?: number;
  pivotX?: number;
  pivotY?: number;
  rotation?: number;
  r?: number;
  g?: number;
  b?: number;
  flipX?: boolean;
  flipY?: boolean;
  page?: number;
  filter?: 'nearest' | 'linear';
  clip?: [number, number, number, number] | null;
};

/** Structural frame target accepting sprite draws. */
export type NineSliceFrameTarget = {
  sprite(
    x: number,
    y: number,
    w: number,
    h: number,
    options: NineSliceOptions & {
      u: number;
      v: number;
      uw: number;
      vh: number;
    },
  ): void;
};

export type TextMeasure =
  | ((text: string) => number)
  | {
      measureText(text: string): {readonly width: number};
    };

export type TextAlign = 'left' | 'center' | 'right' | 'start' | 'end';

export type TextValign = 'top' | 'middle' | 'bottom';

export type DrawTextOptions = {
  align?: TextAlign;
  valign?: TextValign;
  lineHeight?: number;
  fontSize?: number;
};

/** Minimal Canvas 2D context surface used by drawText. */
export type TextDrawContext = {
  readonly font: string;
  textAlign: string;
  textBaseline: string;
  measureText(text: string): {readonly width: number};
  fillText(text: string, x: number, y: number): void;
};

/** Emit up to nine sprites for a nine-slice panel into an advanced frame. */
export function nineSlice(
  frame: NineSliceFrameTarget,
  rect: PanelRect,
  source: NineSliceSource,
  borders: NineSliceBorders,
  opts?: NineSliceOptions,
): void;

/** Split `text` into lines that fit `maxWidth` using canvas-style metrics. */
export function wrapText(
  measure: TextMeasure,
  text: string,
  maxWidth: number,
): string[];

/** Wrap and draw text into a box with horizontal/vertical alignment. Returns laid-out lines. */
export function drawText(
  ctx: TextDrawContext,
  text: string,
  rect: PanelRect,
  opts?: DrawTextOptions,
): string[];
