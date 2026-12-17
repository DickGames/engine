export type BoardSelectAction = {
  type: 'select';
  index: number;
};

export type BoardMoveAction = {
  type: 'move';
  from: number;
  to: number;
};

export type BoardAction = BoardSelectAction | BoardMoveAction;

export type BoardCommands = {
  readonly count: number;
  reset(): void;
  sprite(
    x: number,
    y: number,
    w: number,
    h: number,
    u?: number,
    v?: number,
    uw?: number,
    vh?: number,
    opacity?: number,
  ): void;
};

export type BoardComposeOptions = {
  x?: number;
  y?: number;
  cell?: number;
};

export type Board = {
  readonly size: number;
  readonly tiles: Uint8Array;
  readonly pieces: Uint8Array;
  readonly selected: number;
  apply(action: BoardAction): boolean;
  compose(commands: BoardCommands, options?: BoardComposeOptions): number;
};

export function createBoard(seed?: number): Board;
