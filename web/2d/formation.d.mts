export type FormationAgent = {from: number; to: number};

export type FormationPlanOptions = {
  signal?: AbortSignal;
  maxTicks?: number;
  expectedRevision?: number;
};

export type FormationPlanResult = {
  revision: number;
  paths: Array<number[] | null>;
  unreachable: number[];
  cancelled: boolean;
};

export type Formation = {
  width: number;
  height: number;
  cells: number;
  readonly revision: number;
  cancel(): void;
  plan(
    agents: ReadonlyArray<FormationAgent>,
    costs: Uint8Array,
    options?: FormationPlanOptions,
  ): FormationPlanResult;
};

export function createFormation(width: number, height: number): Formation;
