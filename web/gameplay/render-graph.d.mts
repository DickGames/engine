/** Pure deterministic render-pass planner and runner for Mauri 2D/3D. */

export type RenderPass = {
  id: string;
  reads: readonly string[];
  writes: readonly string[];
  requires?: readonly string[];
  fallback?: RenderPass;
};

export type PlannedPass = {
  id: string;
  reads: string[];
  writes: string[];
  requires: string[];
};

export type RenderPlan = {
  order: string[];
  passes: PlannedPass[];
  external: string[];
  produced: string[];
};

export type ResourceBag = { readonly [name: string]: unknown };

export type PassHandler = (inputs: ResourceBag) => ResourceBag;

export type PassHandlers = { readonly [passId: string]: PassHandler };

export function planPasses(
  passes: readonly RenderPass[],
  capabilities?: readonly string[],
  external?: readonly string[],
): RenderPlan;

export function runPasses(
  plan: RenderPlan,
  resources: ResourceBag,
  handlers: PassHandlers,
): { [name: string]: unknown };

declare const renderGraph: {
  planPasses: typeof planPasses;
  runPasses: typeof runPasses;
};

export default renderGraph;
