export function createAppearancePool<K = string>(options: {
  capacity: number
  load(key: K, slot: number, active: () => boolean): Promise<number> | number
  release(slot: number): void
}): { acquire(key: K): { ready: Promise<number>, release(): void } }

export interface AppearancePass {
  entities: number
  instances: number
  draws: number
  triangles: number
}
interface Frame {
  forward: AppearancePass
  shadow: AppearancePass
  palettes: number
  paletteUploadBytes: number
}
interface Resident {
  vertexBytes: number
  indexBytes: number
  materialTextureBytes: number
  skinJoints: number
}
export interface AppearanceCost extends Resident, Frame {
  models: number
  residentBytes: number
}
/** shared is a subset of total. Frame counts include all uses of selected models. */
export function appearanceCosts(
  resources: {models: Record<string, Resident & {frame: Frame}>},
  actors: readonly (readonly string[])[]
): {actors:number,total:AppearanceCost,shared:AppearanceCost,missing:string[],complete:boolean}
