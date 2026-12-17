/** Pure turn-based tactical phases, AP, reactions, fog for Mauri 2D/3D. */

export type TurnUnitInput = {
  id: string;
  team: string;
  initiative: number;
  ap: number;
  x: number;
  y: number;
  sight?: number;
};

export type TurnUnit = {
  id: string;
  team: string;
  initiative: number;
  ap: number;
  maxAp: number;
  x: number;
  y: number;
  sight: number;
};

export type ControlZone = {
  x: number;
  y: number;
  cost: number;
  team: string;
};

export type TurnsConfig = {
  units: readonly TurnUnitInput[];
  zones?: readonly ControlZone[];
  width: number;
  height: number;
  phases?: readonly string[];
};

export type GridCell = {
  x: number;
  y: number;
};

export type TurnStatus = {
  round: number;
  phase: string | null;
  actor: string | null;
  team: string | null;
  ap: number;
  open: boolean;
  committed: boolean;
  reacting: boolean;
  stack: string[];
};

export type MoveReceipt = TurnStatus & {
  cost: number;
  steps: number;
  zone: number;
};

export type VisibleReport = {
  team: string;
  visible: GridCell[];
  explored: GridCell[];
};

export type InitiativeRow = {
  id: string;
  initiative: number;
};

export type TurnsCheckpoint = {
  units: TurnUnit[];
  explored: Record<string, string[]>;
  phaseIndex: number;
  actorId: string;
  cursor: number;
  round: number;
};

export type TurnsStackFrame = {
  actorId: string;
  phaseIndex: number;
  ap: number;
};

export type TurnsSnapshot = {
  width: number;
  height: number;
  phases: string[];
  zones: ControlZone[];
  units: TurnUnit[];
  order: string[];
  round: number;
  cursor: number;
  open: boolean;
  phaseIndex: number;
  actorId: string | null;
  checkpoint: TurnsCheckpoint | null;
  stack: TurnsStackFrame[];
  explored: Record<string, string[]>;
};

export type Turns = {
  begin(): TurnStatus;
  advance(): TurnStatus;
  spend(n: number): TurnStatus;
  move(x: number, y: number): MoveReceipt;
  react(id: string): TurnStatus;
  resume(): TurnStatus;
  rollback(): TurnStatus;
  commit(): TurnStatus;
  end(): TurnStatus;
  visible(team: string): VisibleReport;
  status(): TurnStatus;
  list(): TurnUnit[];
  snapshot(): TurnsSnapshot;
  restore(snapshot: TurnsSnapshot): void;
};

export function initiativeOrder(
  units: readonly {id: string; initiative: number}[],
): InitiativeRow[];

export function controlZoneCost(
  x: number,
  y: number,
  zones: readonly ControlZone[],
  team: string,
): number;

export function createTurns(config: TurnsConfig): Turns;

export default createTurns;
