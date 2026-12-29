/**
 * The **action economy**: the enforcement layer that rides the generic initiative frame (a bare
 * turn pointer + round counter, where the activation cost is merely tracked-advisory) and makes
 * the Lancer action economy **enforced**.
 *
 * This module is **pure rules** (no I/O, no dice): it answers two questions the room's
 * pre-`resolve` gate needs —
 *   1. *What does this resolution intent cost?* ({@link intentCost}) — an attack is a
 *      Quick action (1 point); an activation costs by its overlay `activation`
 *      (Quick=1, Full=2, free/protocol=0 points, reaction=0 points but consumes a
 *      reaction). The cost also names whether it is a **reaction** (Overwatch and other
 *      `reaction`-activations spend a per-round reaction instead of an action point).
 *   2. *May the actor afford it right now?* ({@link checkBudget}) — out-of-turn ⇒
 *      rejected (a non-reaction by a combatant other than the active one); over-budget ⇒
 *      rejected (not enough action points, or no reaction left this round).
 *
 * The room reads the verdict and rejects a denied intent **before any dice are drawn**
 * (the wall), then folds the accepted intent's cost as a logged `spend_action` alongside
 * the resolution (so undo reverses both). Enforcement is for **resolution intents only** —
 * manual GM-fiat commands (`set_hp`, `set_activation`, …) stay loose-validated.
 *
 * **Budget absent ⇒ inert**: a state with no `turnBudget` returns `ok(undefined)` from
 * {@link checkBudget} with a zero cost.
 *
 * **This file is the module's public face, nothing more.** The implementation lives in `economy/`,
 * split by seam. Upstream of everything sits `economy/types.ts` (the shared `BudgetVerdict`) and
 * `economy/actionShapes.ts` (an action's activation class — Protocol, quick vs full tech — and the
 * held/prepared-action shapes), which `economy/actionId.ts` reads to derive which RAW action an
 * intent IS (and gates its once-per-turn use). On top of those: `economy/cost.ts` (the two headline questions above),
 * `economy/actionAvailability.ts` (per-grain usage ledgers and reactions left),
 * `economy/attackGates.ts` (range / LoS / weapon / Threat / Ram-size target legality),
 * `economy/carriedActions.ts` (what a combatant carries, and the granted-action gate),
 * `economy/weaponState.ts` (recharge / loaded / limited), `economy/featureState.ts` (an affordance's or weapon's state as a row states it), `economy/ordnance.ts` (the turn-virgin
 * window Ordnance and Protocol timing share), `economy/barrage.ts` (the multi-weapon chain), and
 * `economy/selfActions.ts` (Stabilize, Boot Up, Self-Destruct, Overcharge, Full Tech, Engage).
 * The dependency graph between them is acyclic. Every symbol below is re-exported by name rather
 * than with a blanket `export *`, so a helper one module exports only for a sibling to import
 * does not silently widen this module's public surface.
 */

export type { BudgetVerdict } from "./economy/types";

export { intentCost, checkBudget } from "./economy/cost";
export type { IntentCost } from "./economy/cost";

export {
  QUICK_TECH_ACTIVATE_IDS,
  PREPARABLE_ACTION_IDS,
  isAttackShapedHeld,
  isGrantedActionHeld,
  checkPreparableHold,
  frozenTechActivation,
  isProtocolAction,
} from "./economy/actionShapes";

export { actionIdForIntent, actionIdForAttackLike, matchesEarmarkedVerb, earmarkVerbOf, checkActionUseLegality, quickTechOptionLedgerId } from "./economy/actionId";
export type { ActionIdCtx, ActionIdForAttackLikeArgs, CheckActionUseLegalityArgs } from "./economy/actionId";

export {
  ACTIONS_PER_TURN,
  REACTION_SLOT_ALLOWANCE,
  canStillUseAction,
  checkActionAvailable,
  reactionsLeft,
} from "./economy/actionAvailability";
export type { ActionGrain, CheckActionAvailableArgs } from "./economy/actionAvailability";

export {
  DEFAULT_THREAT_RANGE,
  checkOverwatchRange,
  checkAttackRange,
  checkAttackLoS,
  checkAttackWeapon,
  checkWeaponMode,
  checkSuperheavySkirmish,
  checkRamSize,
  checkAttackStance,
  checkActivateSiteRange,
  checkActivateUnitReach,
  checkAttackCellRange,
  checkAttackCellLoS,
  checkTechRange,
} from "./economy/attackGates";
export type {
  CheckOverwatchRangeArgs,
  CheckAttackRangeArgs,
  CheckAttackLoSArgs,
  CheckAttackWeaponArgs,
  CheckWeaponModeArgs,
  CheckActivateSiteRangeArgs,
  CheckActivateUnitReachArgs,
  CheckAttackCellRangeArgs,
  CheckAttackCellLoSArgs,
  CheckTechRangeArgs,
} from "./economy/attackGates";

export {
  legalTechAttackWeaponIds,
  parseGrantedId,
  carriedGrantedActionIds,
  carriedAffordances,
  resolvedCoreActions,
  carriedCoreActionIds,
  carriedPilotFrameActionIds,
  carriedStatusActionIds,
  deployedActionSources,
  deployedActionRefusal,
  carriedBuiltinActivateIds,
  legalActivateActionIds,
  isActivateActionCarried,
  resolveAffordance,
  isActivateActionLegal,
  checkGrantedActionLegality,
} from "./economy/carriedActions";
export type {
  DeployedActionSource,
  AffordanceResolution,
  ResolveAffordanceArgs,
  IsActivateActionLegalArgs,
  CheckGrantedActionLegalityArgs,
} from "./economy/carriedActions";

export { checkWeaponRecharge, checkTechAttackRecharge, checkLoaded, checkLimited, checkProfileByState } from "./economy/weaponState";

export { clauseCapState, featureState } from "./economy/featureState";
export type { FeatureState, FeatureStateArgs } from "./economy/featureState";
export type { CheckWeaponRechargeArgs, CheckLoadedArgs, CheckLimitedArgs } from "./economy/weaponState";

export { COVERING_FIRE_ACTION, COVERING_FIRE_MARK_STATUS, COVERING_FIRE_REACTION, checkCoveringFireCast, hasCoveringFireMarkFrom, isHeavyRangedWeapon } from "./economy/coveringFire";
export { ANTI_MATERIEL_RIFLE_ID, IMPENDING_THREAT_SHOT_STATUS, MOVING_TARGET_SHOT_STATUS, SUPPRESS_SHOT_STATUS, SUPPRESSED_STATUS, OVERWATCH_REACTION, REACTION_SHOT_GRANTS, reactionAttackName, reactionShotGrant, reactionShotGrantFor } from "./economy/reactionShot";
export type { ReactionShotGrant, ReactionShotGrantSpec } from "./economy/reactionShot";

export { isTurnVirgin, checkOrdnanceWindow, checkOrdnance, checkOrdnanceEngagement } from "./economy/ordnance";
export type { CheckOrdnanceArgs, CheckOrdnanceEngagementArgs } from "./economy/ordnance";

export {
  barrageLoadout,
  isRiderShot,
  pairedAuxRiderOf,
  hasEligibleSkirmishRider,
  isAttackLockContinuation,
  checkBarrageOpener,
  checkBarrageCommit,
  checkBarrageContinuation,
  hasLegalBarrageContinuation,
  hasLegalSkirmishContinuation,
  weaponAttackCount,
  checkStopBarrageAsSkirmish,
  mountKeyOf,
  attackMounts,
  weaponFireBlock,
  lockPairingBlock,
} from "./economy/barrage";
export type {
  IsRiderShotArgs,
  IsAttackLockContinuationArgs,
  CheckBarrageContinuationArgs,
  CheckBarrageCommitArgs,
  CheckStopBarrageAsSkirmishArgs,
  AttackMount,
  WeaponFireBlockArgs,
  LockPairingBlockArgs,
  BarrageLockAfter,
} from "./economy/barrage";

export {
  checkFullTechOpener,
  checkFullTechContinuation,
  checkStabilizeLegality,
  checkBootUpLegality,
  checkSelfDestructLegality,
  checkOverchargeLegality,
  hasCompConSystem,
  checkEngageCompConLegality,
  checkTakeBackCompConLegality,
} from "./economy/selfActions";

// Status-keyed action legality lives in its own leaf module, `statusLegality.ts` — NOT here —
// because `reactionRegistry.ts` (which `resolve/damageApply.ts` imports, behind the `resolve.ts`
// facade that this file's `economy/` modules import `selectWeapon` from) also needs
// `checkReactionStatusLegality`; importing it from here would close the cycle
// `economy.ts → economy/cost.ts → resolve.ts → resolve/damageApply.ts → reactionRegistry.ts →
// economy.ts`. Re-exported below
// so a `from "./economy"` import (the room, this file's own tests) still reaches it.
export {
  checkActorStatusLegality,
  checkReactionStatusLegality,
  checkJammedBenefitLegality,
  type CheckActorStatusLegalityArgs,
} from "./statusLegality";
