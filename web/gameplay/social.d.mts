/** Role assignment, daily schedule windows, and pair trust/reputation for Mauri. */

export type SocialAgent = {
  id: string;
  skills: Record<string, number>;
  available?: boolean;
};

export type SocialJob = {
  id: string;
  role: string;
  priority?: number;
};

export type RoleAssignment = {
  agent: string;
  job: string;
};

export type ScheduleEntry = {
  id: string;
  start: number;
  end: number;
};

export type RelationsOptions = {
  min?: number;
  max?: number;
};

export type RelationEntry = {
  from: string;
  to: string;
  trust: number;
  reputation: number;
};

export type RelationsSnapshot = {
  min: number;
  max: number;
  entries: RelationEntry[];
};

export type Relations = {
  changeTrust(from: string, to: string, amount: number): number;
  changeReputation(from: string, to: string, amount: number): number;
  trust(from: string, to: string): number;
  reputation(from: string, to: string): number;
  snapshot(): RelationsSnapshot;
  restore(snapshot: RelationsSnapshot): void;
};

export function assignRoles(
  agents: readonly SocialAgent[],
  jobs: readonly SocialJob[],
): RoleAssignment[];

export function scheduleAt(
  schedule: readonly ScheduleEntry[],
  minute: number,
): ScheduleEntry[];

export function createRelations(options?: RelationsOptions): Relations;

declare const social: {
  assignRoles: typeof assignRoles;
  scheduleAt: typeof scheduleAt;
  createRelations: typeof createRelations;
};

export default social;
