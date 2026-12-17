/** Persistent multi-scene campaign with transactional quest reward resolution. */

export type CampaignReward = {
  readonly item?: string;
  readonly flags?: readonly string[];
  readonly reputation?: number;
};

export type CampaignActorInput = {
  readonly scene: string;
  readonly inventory?: readonly string[];
};

export type CampaignActor = {
  readonly scene: string;
  readonly inventory: readonly string[];
};

export type CampaignConfig = {
  readonly scenes: readonly string[];
  readonly actors: Readonly<Record<string, CampaignActorInput>>;
  readonly capacity: number;
  readonly rewards?: Readonly<Record<string, CampaignReward>>;
};

/** Subset of gameplay/quests snapshot; rewardsClaimed is authoritative. */
export type CampaignQuestSnapshot = {
  readonly rewardsClaimed: Readonly<Record<string, boolean>>;
};

export type CampaignSnapshot = {
  readonly version: 1;
  readonly capacity: number;
  readonly scenes: readonly string[];
  readonly actors: Readonly<Record<string, CampaignActor>>;
  readonly flags: readonly string[];
  readonly reputation: number;
  readonly claimed: readonly string[];
};

export type Campaign = {
  transferActor(actorId: string, sceneId: string): CampaignSnapshot;
  resolveQuest(actorId: string, questSnapshot: CampaignQuestSnapshot): CampaignSnapshot;
  facts(actorId: string): string[];
  getActor(actorId: string): CampaignActor;
  snapshot(): CampaignSnapshot;
  restore(snapshot: CampaignSnapshot): CampaignSnapshot;
  rewards(): Readonly<Record<string, CampaignReward>>;
};

export function createCampaign(config: CampaignConfig): Campaign;
export default createCampaign;
