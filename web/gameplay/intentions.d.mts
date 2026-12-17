/** Long-horizon NPC intentions: needs, deadlines, bounded planning, handover. */

export type IntentionsNeedDef = {
  id: string;
  level?: number;
  decay?: number;
  critical?: number;
  deadlineAt?: number;
};

export type IntentionsTaskDef = {
  id: string;
  duration: number;
  priority?: number;
  risk?: number;
  satisfies?: string;
  resources?: readonly string[];
  qualifications?: readonly string[];
};

export type IntentionsAgentDef = {
  id: string;
  qualifications?: readonly string[];
};

export type IntentionsConfig = {
  now?: number;
  needs: readonly IntentionsNeedDef[];
  tasks: readonly IntentionsTaskDef[];
  agents: readonly IntentionsAgentDef[];
  maxPlanNodes?: number;
  horizon?: number;
};

export type PlanStep = {
  taskId: string;
  startAt: number;
  endAt: number;
};

export type PlanStatus = 'found' | 'budget' | 'empty';

export type PlanResult = {
  status: PlanStatus;
  steps: PlanStep[];
  score: number;
  visited: number;
};

export type PlanOptions = {
  horizon?: number;
  maxPlanNodes?: number;
};

export type TickResult = {
  now: number;
  completed: string[];
};

export type StartResult = {
  taskId: string;
  agentId: string;
  progress: number;
  resources: string[];
};

export type CancelResult = {
  taskId: string;
  agentId: string;
  progress: number;
  duration: number;
};

export type HandoverReason =
  | 'not_running'
  | 'target_busy'
  | 'unqualified'
  | 'reservation_mismatch';

export type HandoverResult =
  | {
      ok: true;
      taskId: string;
      fromAgent: string;
      toAgent: string;
      progress: number;
      resources: string[];
    }
  | {
      ok: false;
      reason: HandoverReason;
    };

export type IntentionsNeedSnapshot = {
  id: string;
  level: number;
};

export type IntentionsRunningSnapshot = {
  taskId: string;
  agentId: string;
  progress: number;
  resources: string[];
};

export type IntentionsReserveSnapshot = {
  resourceId: string;
  taskId: string;
  agentId: string;
};

export type IntentionsProgressSnapshot = {
  taskId: string;
  progress: number;
};

export type IntentionsSnapshot = {
  now: number;
  needs: IntentionsNeedSnapshot[];
  running: IntentionsRunningSnapshot[];
  reserves: IntentionsReserveSnapshot[];
  progress: IntentionsProgressSnapshot[];
};

export type IntentionsBoard = {
  tick(at: number): TickResult;
  plan(agentId: string, options?: PlanOptions): PlanResult;
  start(input: { agentId: string; taskId: string }): StartResult;
  cancel(input: { agentId: string }): CancelResult;
  handover(input: { fromAgent: string; toAgent: string; taskId: string }): HandoverResult;
  snapshot(): IntentionsSnapshot;
  restore(snapshot: IntentionsSnapshot): IntentionsSnapshot;
};

export function createIntentions(config: IntentionsConfig): IntentionsBoard;

declare const intentions: {
  createIntentions: typeof createIntentions;
};

export default intentions;