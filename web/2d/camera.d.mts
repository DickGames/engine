export type Point2 = {x: number; y: number};
export type Cell2 = {col: number; row: number};
export type Bounds2 = {minX: number; minY: number; maxX: number; maxY: number};
export type SafeInsets = {top?: number; right?: number; bottom?: number; left?: number};
export type Matrix2 = {a: number; b: number; c: number; d: number; tx: number; ty: number};
export type Parallax = number | {x?: number; y?: number};
export type PixelSnapInput = false | true | 'virtual' | 'buffer' | 'device' | number;
export type PixelSnap = false | 'virtual' | 'buffer' | number;
export type CellAnchor =
  | 'center'
  | 'topLeft'
  | 'origin'
  | 'top'
  | 'right'
  | 'bottom'
  | 'left'
  | {x: number; y: number};

export type ProjectionOptions = {
  type?: 'ortho' | 'orthographic' | 'iso' | 'isometric';
  tileWidth: number;
  tileHeight?: number;
  originX?: number;
  originY?: number;
};

export type Projection = {
  type: 'ortho' | 'iso';
  tileWidth: number;
  tileHeight: number;
  originX: number;
  originY: number;
  cellToWorld(col: number, row: number, anchor?: CellAnchor): Point2;
  worldToCell(wx: number, wy: number): Cell2;
  cellPolygon(col: number, row: number): Point2[];
  cellBounds(col: number, row: number): Bounds2;
};

export type HitTarget = {
  visible?: boolean;
  interactive?: boolean;
  contains?(wx: number, wy: number): boolean;
  minX?: number;
  minY?: number;
  maxX?: number;
  maxY?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  anchorX?: number;
  anchorY?: number;
  z?: number;
  sortY?: number;
};

export type Viewport = {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly cssWidth?: number;
  readonly cssHeight?: number;
  readonly scale?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly contentWidth?: number;
  readonly contentHeight?: number;
  readonly bufferWidth?: number;
  readonly bufferHeight?: number;
  readonly safe?: Required<SafeInsets>;
  setVirtual?(width: number, height: number): void;
  setSafe?(safe?: SafeInsets): void;
  resize?(cssWidth: number, cssHeight: number, dpr?: number): void;
  clientToVirtual(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
  ): Point2 & {inside: boolean};
  virtualToClient(
    x: number,
    y: number,
    originLeft?: number,
    originTop?: number,
  ): Point2;
};

export type CameraOptions = {
  viewport?: Viewport;
  width?: number;
  height?: number;
  dpr?: number;
  cssWidth?: number;
  cssHeight?: number;
  safe?: SafeInsets;
  x?: number;
  y?: number;
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  bounds?: Bounds2 | null;
  pixelSnap?: PixelSnapInput;
  projection?: Projection | ProjectionOptions | null;
};

export type FollowTarget = Point2 | (() => Point2 | null | undefined) | null;
export type FollowOptions = {
  smoothing?: number;
  offsetX?: number;
  offsetY?: number;
  deadzone?: {width?: number; height?: number} | null;
};

export type CameraHud = {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  cssToHud(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
  ): Point2 & {inside: boolean};
  hudToCss(vx: number, vy: number, originLeft?: number, originTop?: number): Point2;
  hudToBuffer(vx: number, vy: number): Point2;
  bufferToHud(bx: number, by: number): Point2;
  worldToHud(wx: number, wy: number, parallax?: Parallax): Point2;
  hudToWorld(vx: number, vy: number, parallax?: Parallax): Point2;
  viewMatrix(): Matrix2;
  bufferMatrix(): Matrix2;
  anchor(ax?: number, ay?: number, offsetX?: number, offsetY?: number): Point2;
};

export type Camera = {
  viewport: Viewport;
  hud: CameraHud;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly bounds: Bounds2 | null;
  readonly pixelSnap: PixelSnap;
  readonly projection: Projection | null;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly bufferWidth: number;
  readonly bufferHeight: number;
  setPosition(x: number, y: number): Camera;
  pan(dx: number, dy: number): Camera;
  panScreen(dvx: number, dvy: number): Camera;
  setZoom(zoom: number): number;
  setZoomLimits(minZoom: number, maxZoom: number): Camera;
  zoomAt(zoom: number, vx?: number, vy?: number): number;
  zoomBy(factor: number, vx?: number, vy?: number): number;
  zoomAtCss(
    zoom: number,
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
  ): number;
  zoomAtBuffer(zoom: number, bx: number, by: number): number;
  setBounds(bounds: Bounds2 | null): Camera;
  setPixelSnap(pixelSnap: PixelSnapInput): Camera;
  setProjection(projection: Projection | ProjectionOptions | null): Camera;
  resize(cssWidth: number, cssHeight: number, dpr?: number): Camera;
  setVirtual(width: number, height: number): Camera;
  setSafe(safe?: SafeInsets): Camera;
  follow(target: FollowTarget, options?: FollowOptions): Camera;
  unfollow(): Camera;
  update(dt?: number): Point2;
  snapPoint(vx: number, vy: number): Point2;
  viewMatrix(parallax?: Parallax): Matrix2;
  bufferMatrix(parallax?: Parallax): Matrix2;
  visibleBounds(parallax?: Parallax): Bounds2 & {width: number; height: number};
  cssToVirtual(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
  ): Point2 & {inside: boolean};
  virtualToCss(vx: number, vy: number, originLeft?: number, originTop?: number): Point2;
  virtualToBuffer(vx: number, vy: number): Point2;
  bufferToVirtual(bx: number, by: number): Point2;
  cssToBuffer(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
  ): Point2 & {inside: boolean};
  bufferToCss(bx: number, by: number, originLeft?: number, originTop?: number): Point2;
  worldToVirtual(wx: number, wy: number, parallax?: Parallax): Point2;
  virtualToWorld(vx: number, vy: number, parallax?: Parallax): Point2;
  worldToBuffer(wx: number, wy: number, parallax?: Parallax): Point2;
  bufferToWorld(bx: number, by: number, parallax?: Parallax): Point2;
  cssToWorld(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
    parallax?: Parallax,
  ): Point2 & {inside: boolean};
  worldToCss(
    wx: number,
    wy: number,
    originLeft?: number,
    originTop?: number,
    parallax?: Parallax,
  ): Point2;
  worldToCell(wx: number, wy: number): Cell2;
  cellToWorld(col: number, row: number, anchor?: CellAnchor): Point2;
  virtualToCell(vx: number, vy: number, parallax?: Parallax): Cell2;
  cellToVirtual(
    col: number,
    row: number,
    anchor?: CellAnchor,
    parallax?: Parallax,
  ): Point2;
  bufferToCell(bx: number, by: number, parallax?: Parallax): Cell2;
  cellToBuffer(
    col: number,
    row: number,
    anchor?: CellAnchor,
    parallax?: Parallax,
  ): Point2;
  cssToCell(
    clientX: number,
    clientY: number,
    originLeft?: number,
    originTop?: number,
    parallax?: Parallax,
  ): Cell2 & {inside: boolean};
  cellToCss(
    col: number,
    row: number,
    originLeft?: number,
    originTop?: number,
    anchor?: CellAnchor,
    parallax?: Parallax,
  ): Point2;
  hitWorld<T extends HitTarget>(wx: number, wy: number, items?: Iterable<T>): T | null;
  hitVirtual<T extends HitTarget>(
    vx: number,
    vy: number,
    items?: Iterable<T>,
    parallax?: Parallax,
  ): T | null;
  hitCss<T extends HitTarget>(
    clientX: number,
    clientY: number,
    items?: Iterable<T>,
    originLeft?: number,
    originTop?: number,
    parallax?: Parallax,
  ): T | null;
};

export function createProjection(options: ProjectionOptions): Projection;

export function hitTestAll<T extends HitTarget>(
  wx: number,
  wy: number,
  items?: Iterable<T>,
): T[];

export function hitTest<T extends HitTarget>(
  wx: number,
  wy: number,
  items?: Iterable<T>,
): T | null;

export function createCamera(options?: CameraOptions): Camera;
