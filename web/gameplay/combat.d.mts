export interface AttackAttacker { id: string; power: number; ap: number; }
export interface AttackTarget { id: string; hp: number; armor: number; }
export interface AttackOptions { cost?: number; cover?: number; block?: boolean; reaction?: boolean; }
export interface AttackResult {
  attacker: AttackAttacker;
  target: AttackTarget;
  damage: number;
  events: string[];
}
export declare function resolveAttack(attacker: AttackAttacker, target: AttackTarget, options?: AttackOptions): AttackResult;

export interface Combatant { id: string; initiative: number; }
export declare function initiativeOrder(combatants: readonly Combatant[]): Combatant[];

export interface ReactionChainResult { order: string[]; cycles: string[][]; truncated: boolean; }
export declare function runReactionChain(start: string, edges: (id: string) => readonly string[], maxSteps?: number): ReactionChainResult;

export interface GridPoint { x: number; y: number; }
export declare function lineOfSight(x0: number, y0: number, x1: number, y1: number, blocked: (x: number, y: number) => boolean): GridPoint[];
