export function createAppearancePool<K = string>(options: {
  capacity: number
  load(key: K, slot: number, active: () => boolean): Promise<number> | number
  release(slot: number): void
}): { acquire(key: K): { ready: Promise<number>, release(): void } }
