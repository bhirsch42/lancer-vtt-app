/**
 * `@lancer-vtt/rules` headless referee. See `./types.ts` for the plan/executor type contract
 * and `./scratchExecutor.ts` for the scratch-history primitive every entry point builds on.
 * This barrel surfaces through the package root (`../../index.ts`) like every other
 * `packages/rules/src/encounter/*` module.
 */
export type {
  RefereeCtx,
  RefereePlanEntry,
  RefereeNeedsDecision,
  RefereeRejection,
  RefereePlan,
} from "./types";

export type { ScratchExecutor, ScratchExecutorResult } from "./scratchExecutor";
export { createScratchExecutor } from "./scratchExecutor";
