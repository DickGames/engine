export interface QuestChoice {
  id: string;
  to: string;
  requires?: string[];
}

export interface QuestNode {
  choices?: QuestChoice[];
  deadline?: number;
  failure?: string;
  reward?: string;
  terminal?: boolean;
}

export type QuestNodes = Record<string, QuestNode>;

export interface QuestSnapshot {
  nodeId: string;
  turns: number;
  visited: Record<string, number>;
  rewardsClaimed: Record<string, boolean>;
  failed: boolean;
  failureReason: string | null;
  done: boolean;
  history: string[];
  enteredAt: number;
}

export interface Quest {
  choices(facts: string[]): string[];
  choose(id: string, facts: string[]): QuestSnapshot;
  tick(n?: number): QuestSnapshot;
  snapshot(): QuestSnapshot;
  restore(snapshot: QuestSnapshot): QuestSnapshot;
}

export function createQuest(nodes: QuestNodes, startId: string): Quest;
export default createQuest;
