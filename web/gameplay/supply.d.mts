export interface Warehouse { id: string; material: string; stock: number }
export interface Route { id: string; from: string; to: string; material: string; capacity: number; travelTicks: number }
export interface Consignment { id: string; material: string; amount: number; remainingPath: string[]; routeIndex: number; ticksLeft: number; origin: string; destination: string }
export interface Socket { id: string; material: string; cost: number }
export interface Exit { id: string; age: number }
export interface Structure { cost: number; id: string; type: string; material: string; supportIds: string[]; exitIds: string[]; loadBearing: boolean }
export interface SupplySnapshot { warehouses: Warehouse[]; routes: Route[]; consignments: Consignment[]; sockets: Socket[]; exits: Exit[]; structures: Structure[]; tick: number }
export interface Supply {
  snapshot(): SupplySnapshot;
  restore(snapshot: SupplySnapshot): SupplySnapshot;
  addWarehouse(id: string, material: string, stock: number): SupplySnapshot;
  addRoute(id: string, from: string, to: string, material: string, capacity: number, travelTicks: number): SupplySnapshot;
  send(origin: string, destination: string, material: string, amount: number): SupplySnapshot;
  tick(amount?: number): SupplySnapshot;
  addExit(id: string, age?: number): SupplySnapshot;
  addSocket(id: string, material: string, cost: number): SupplySnapshot;
  build(id: string, type: string, material: string, supportIds?: string[], exitIds?: string[], loadBearing?: boolean): SupplySnapshot;
  removeStructure(id: string): SupplySnapshot;
}
export function createSupply(config?: Partial<SupplySnapshot>): Supply;
