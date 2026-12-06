export interface ScreenLabel {
  x: number
  y: number
  w: number
  h: number
  visible?: () => boolean
}
export function screenLabels<T extends ScreenLabel>(
  candidates: Iterable<T>, width: number, height: number, gap?: number
): T[]
