/** Primary-button tap in canvas buffer pixels. Drags beyond deadZone are ignored. */
export function createTap(
  target: HTMLCanvasElement,
  onTap: (x: number, y: number) => void,
  options?: {deadZone?: number},
): {dispose(): void};
