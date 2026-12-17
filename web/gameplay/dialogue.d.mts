export type DialogueAnswer = {
  readonly id: string;
  readonly to: string;
  readonly requires?: readonly string[];
  readonly grant?: readonly string[];
  readonly reputation?: number;
};

export type DialogueNode = {
  readonly text: string;
  readonly speaker: string;
  readonly answers: readonly DialogueAnswer[];
  readonly end?: boolean;
};

export type DialogueNodes = Readonly<Record<string, DialogueNode>>;

export type DialogueSnapshot = {
  readonly current: string;
  readonly history: readonly string[];
  readonly flags: readonly string[];
  readonly reputation: number;
};

export type Dialogue = {
  view(): string[];
  say(id: string): DialogueSnapshot;
  snapshot(): DialogueSnapshot;
  restore(snapshot: DialogueSnapshot): DialogueSnapshot;
};

export function createDialogue(nodes: DialogueNodes, start: string): Dialogue;
