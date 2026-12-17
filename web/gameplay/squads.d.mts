/** NPC squad collective plan: leadership, morale/personality, shelter evacuation. */

export type SquadUnassignedReason =
  | 'dead'
  | 'no_leader'
  | 'no_escort'
  | 'no_route'
  | 'capacity'
  | 'no_shelter';

export type SquadAssignmentRole = 'self' | 'escort' | 'ward';

export type SquadMemberInput = {
  readonly id: string;
  readonly location: string;
  readonly morale: number;
  readonly personality: number;
  readonly vulnerable?: boolean;
  readonly alive?: boolean;
};

export type SquadShelterInput = {
  readonly id: string;
  readonly location: string;
  readonly capacity: number;
  readonly occupied?: number;
};

export type SquadRouteInput = {
  readonly from: string;
  readonly to: string;
  readonly cost: number;
};

export type SquadMember = {
  readonly id: string;
  readonly location: string;
  readonly morale: number;
  readonly personality: number;
  readonly vulnerable: boolean;
  readonly alive: boolean;
};

export type SquadShelter = {
  readonly id: string;
  readonly location: string;
  readonly capacity: number;
  readonly occupied: number;
};

export type SquadRoute = {
  readonly from: string;
  readonly to: string;
  readonly cost: number;
};

export type SquadAssignment = {
  readonly member: string;
  readonly shelter: string;
  readonly path: readonly string[];
  readonly cost: number;
  readonly role: SquadAssignmentRole;
  readonly pair?: string;
};

export type SquadUnassigned = {
  readonly member: string;
  readonly reason: SquadUnassignedReason;
};

export type SquadShelterView = {
  readonly id: string;
  readonly location: string;
  readonly capacity: number;
  readonly occupied: number;
  readonly reserved: number;
  readonly free: number;
};

export type SquadPlan = {
  readonly leader: string | null;
  readonly assignments: readonly SquadAssignment[];
  readonly unassigned: readonly SquadUnassigned[];
  readonly shelters: readonly SquadShelterView[];
};

export type SquadsPlanInput = {
  readonly members?: readonly SquadMemberInput[];
  readonly shelters?: readonly SquadShelterInput[];
  readonly routes?: readonly SquadRouteInput[];
};

export type SquadsOptions = SquadsPlanInput;

export type SquadsSnapshot = {
  readonly version: 1;
  readonly members: readonly SquadMember[];
  readonly shelters: readonly SquadShelter[];
  readonly routes: readonly SquadRoute[];
  readonly plan: SquadPlan | null;
};

export type Squads = {
  addMember(input: SquadMemberInput): SquadMember;
  addShelter(input: SquadShelterInput): SquadShelter;
  addRoute(input: SquadRouteInput): SquadRoute;
  plan(): SquadPlan;
  casualty(memberId: string): SquadPlan;
  setOccupied(shelterId: string, occupied: number): SquadPlan;
  snapshot(): SquadsSnapshot;
  restore(snapshot: SquadsSnapshot): SquadsSnapshot;
};

export declare const SQUAD_UNASSIGNED_REASONS: {
  readonly dead: 'dead';
  readonly no_leader: 'no_leader';
  readonly no_escort: 'no_escort';
  readonly no_route: 'no_route';
  readonly capacity: 'capacity';
  readonly no_shelter: 'no_shelter';
};

export function planSquads(input: SquadsPlanInput): SquadPlan;

export function createSquads(options?: SquadsOptions): Squads;

export default createSquads;
