/**
 * @lancer-vtt/rules — pure stat computation over raw roster data + the local
 * Compendium, plus the authority-side combat-resolution primitives. The
 * *computed* half of the raw-vs-computed split: nothing here is stored, synced,
 * or undone.
 *
 * Layers:
 *   - the bonus engine (`applyBonus` / `makeBonusApplier` + `evaluateModifier`):
 *     overwrite/replace/additive stacking and `{grit}{ll}{hull}{agi}{sys}{eng}`
 *     formula evaluation;
 *   - `compute(pilot, compendium)`: the MVP stat selectors (grit, HP, evasion,
 *     edef, speed, heatcap, repcap, save, sensor, tech-attack, SP, size, limited);
 *   - spawn adapters (`spawnMech` / `spawnNpc`): source → frozen combatant base;
 *   - the **dice module** (`roll` + builders over an injectable `DiceSource`):
 *     pure, structured-descriptor dice for combat resolution — d20, NdM,
 *     accuracy/difficulty, crit-doubling, overkill reroll;
 *   - the **resolver** (`resolve` over an injectable `InputSource`): the
 *     authority-side attack-resolution pass — runs the rules once, draws-and-records
 *     each die into a resolved step list;
 *   - **statuses as overlay modifiers** (effects-engine seed entries): Impaired/Lock On/
 *     Shredded are overlay `modifier`s the resolver folds into the stat/roll math;
 *     Stunned/Slowed/Immobilized/Prone are *advisory* modifiers (no math, only a
 *     surfaced warning).
 *
 * Depends on `@lancer-vtt/domain` (raw types) and `@lancer-vtt/compendium`
 * (content lookup) only — never on command machinery. The dice module has no
 * deps at all (leaf math the resolver consumes).
 */

export { applyBonus, makeBonusApplier, evaluateModifier } from "./bonus";
export type { Bonus, ModifierValue, ModifierVars } from "./bonus";

export { compute, getGrit } from "./compute";
export type {
  ComputedPilot,
  ComputedPilotStats,
  ComputedMech,
  ComputedMechStats,
} from "./compute";

export {
  DiceExhaustedError,
  randomDiceSource,
  scriptedDiceSource,
  recordingDiceSource,
  seededDiceSource,
  netAccuracy,
  roll,
  rollD20,
  rollDamage,
  rollOverkill,
} from "./dice";
export type {
  DiceSource,
  RecordingDiceSource,
  DiceDescriptor,
  DieDraw,
  RollResult,
  OverkillReroll,
} from "./dice";

export { spawnDrone, spawnMech, spawnMine, spawnMineFromGear, gearDeployableMineProfile, spawnNpc, spawnAsset, spawnObject, spawnObjectGroup, spawnPilot } from "./encounter/spawn";
// A frame's trait and core-system entries with their synthesized affordance ids: the unit sheet's
// loadout names a frame's rows by the same ids the freeze minted, so their state reads `featureState`.
export { frameTraitEffectEntries, frameEffectEntries } from "./encounter/spawn";
// The roster-side unit sheet (BUILD posture) reads the same weapon, system and effect-id freezes the
// mech and pilot spawns use, so a build page and its spawned unit print the same rows.
export { freezeMechWeapons, freezePilotGearWeapons, freezeSystems, freezePilotEffectIds } from "./encounter/spawn";
export type {
  SpawnResult,
  NpcClassBlock,
  NpcStatBlock,
  NpcTier,
  SpawnDroneArgs,
  SpawnMineArgs,
  SpawnMineFromGearArgs,
  GearMineProfileArgs,
  SpawnNpcArgs,
  SpawnObjectArgs,
  SpawnAssetArgs,
  SpawnAssetResult,
  AssetAxis,
  SpawnObjectGroupArgs,
  SpawnPilotArgs,
} from "./encounter/spawn";

// NPC composition engine — template/optional feature resolution + merge, the optional-feature-
// budget arithmetic (advisory), and the NPC bonus pre-pass. `spawnNpc` calls these internally;
// the CLI reuses them directly to print its skipped-bonus-id note and its `npc-info` budget
// preview without re-running a full spawn. `resolveOriginFeatures` is the one-origin base/optional
// pool read `npc-info` and the `add --npc --feature` typo-check both need.
export {
  composeNpcFeatures,
  computeNpcOptionalBudgets,
  resolveNpcStats,
  applyNpcStatBonuses,
  resolveOriginFeatures,
} from "./encounter/spawn";
export type {
  NpcTemplateBlock,
  NpcComposition,
  ComposeNpcFeaturesArgs,
  NpcOptionalBudget,
  NpcOptionalBudgets,
  ResolvedNpcStats,
  NpcBonusPassResult,
} from "./encounter/spawn";

// The encounter→roster commit extractor (printed-mech-state) — post-fight combatant →
// sparse `apply_printed_mech_state` payload (or a typed skip for non-committable combatants).
export { extractPrintedMechState, planCommit, printedMechMaxes } from "./encounter/commit";
export type { CommitOutcome, CommitPayload, CommitPlan, CommitPlanSkip, CommitRow, CommitRowValues, CommitSkip, NpcCommitRow, NpcWearValues } from "./encounter/commit";

// The RAW NPC action vocabulary — the data-driven catalog the NPC control surface reads, and the
// seam where each action goes live.
export { NPC_ACTIONS, npcActionValueLabel } from "./encounter/npcActions";
export type { NpcAction, NpcActionCategory, NpcActionCost, NpcActionStatus, NpcActionValueKind } from "./encounter/npcActions";

// The RAW mech (PC) action vocabulary — the mech twin of NPC_ACTIONS: the data-driven catalog the
// MECH CONTROL surface reads, and the seam where each action goes live.
export { MECH_ACTIONS, mechActionValueLabel } from "./encounter/mechActions";
export type { MechAction, MechActionCategory, MechActionCost, MechActionStatus, MechActionRoute, MechActionValueKind } from "./encounter/mechActions";

// The RAW pilot (on-foot) action vocabulary — the pilot twin of NPC_ACTIONS/MECH_ACTIONS: a
// genuinely narrower on-foot vocabulary (Fight, not Skirmish; no systems/Barrage/Stabilize/tech).
export { PILOT_ACTIONS } from "./encounter/pilotActions";
export type { PilotAction, PilotActionCategory, PilotActionCost, PilotActionStatus } from "./encounter/pilotActions";

// The unified action registry — the per-combatant action enumerator: one merged list of
// descriptors (core ∪ loadout-granted), each carrying its resolution route.
export { enumerateActions, directedDeployRequirement } from "./encounter/actionRegistry";
export type {
  ActionDescriptor,
  ActionSource,
  ActionTargeting,
  DirectedDeployRequirement,
  DirectedDeployRequirementArgs,
  DeployRequirementLiveness,
  EnumerateActionsArgs,
} from "./encounter/actionRegistry";

// The global core-action catalog — the spawn adapters' own helper for stamping a kind's frozen
// `base.coreActionIds`; surfaced so callers that build combatants outside a spawn adapter (e.g.
// e2e fixtures) can stamp it too.
export { coreActionIdsFor } from "./encounter/coreActionCatalog";
export type { CoreActionProvenance } from "./encounter/coreActionCatalog";

// The Quick Tech menu — Quick Tech as a chooser over the four built-ins {Bolster, Invade, Lock On,
// Scan}, each routing to its existing resolver; plus the option-legality seam shared with the NPC
// tech path (Biological tech-immunity).
export { QUICK_TECH_OPTIONS, quickTechOption, legalQuickTechOptions, quickTechIntent, techMenuPick } from "./encounter/quickTech";
export type { QuickTechOption, QuickTechRoute, QuickTechLegalityCtx, QuickTechIntentArgs } from "./encounter/quickTech";

export {
  resolve,
  resolveActivate,
  resolveBurnTick,
  BURN_SAVE_DC,
  diceInputSource,
  ResolveError,
  FIRED_TRIGGER_POINTS,
  isMeleeActionAttack,
  FALLBACK_WEAPON,
  attackWeaponMode,
  isRangedWeaponAttack,
  damageTypePromptId,
  isVariableDamagePromptId,
  VARIABLE_DAMAGE_TYPE_OPTIONS,
  previewAttackDeclaredChoice,
  previewOptInRiders,
  previewOptInActionRiders,
} from "./encounter/resolve";
export { attacksTargets, sparesAllies, usableWhileJammed } from "./encounter/resolve/weaponOwnDamage";
export type { PreviewAttackDeclaredChoiceArgs, AttackWeaponModeArgs } from "./encounter/resolve";
export type { PreviewOptInRidersArgs, OptInRiderPreview } from "./encounter/resolve";
export type { PreviewOptInActionRidersArgs } from "./encounter/resolve";
export {
  resolveDangerousTerrainCheck,
  DANGEROUS_TERRAIN_DC,
  DANGEROUS_TERRAIN_DAMAGE,
  DANGEROUS_TERRAIN_RESOURCE_KEY,
} from "./encounter/resolve";
export { resolveStatusLostHandlers } from "./encounter/resolve";
export type { LostStatus } from "./encounter/resolve";
export type { ResolveDangerousTerrainArgs } from "./encounter/resolve";
// The room-driven lifecycle trigger points (turn_start/turn_end/round_start/round_end), the
// sibling of `resolveStatusLostHandlers` above.
export { resolveLifecycleTrigger } from "./encounter/resolve";
export type { ResolveLifecycleTriggerArgs, LifecycleTriggerPoint } from "./encounter/resolve";
// The room-level action-observation seam's fire: the referee's `fireActionTaken` calls this AFTER
// the action-economy command (boost/grant_overcharge/prepare/the generic actionUses-bumping
// spend_action) has already committed.
export { resolveActionTakenTrigger } from "./encounter/resolve";
export type { ResolveActionTakenTriggerArgs } from "./encounter/resolve";
// The `on_move` bus point's fire, the sibling of `resolveActionTakenTrigger` above: `refereeMove`
// calls this at the pre-move checkpoint, once the Overwatch offer gather clears.
export { resolveMoveTrigger } from "./encounter/resolve";
export type { ResolveMoveTriggerArgs } from "./encounter/resolve";
// The `on_trample` bus point's fire (`npc-features-fielded-roster` Phase 5.1): `trampleInto`
// (`referee/moveFollowups.ts`) calls this once per character a Trampling mover's committed path
// crossed.
export { resolveTrampleTrigger, resolveDamageTrigger } from "./encounter/resolve";
export type { ResolveTrampleTriggerArgs, ResolveDamageTriggerArgs } from "./encounter/resolve";
// The attack-ordinal reset — the `first_attack_this_turn` predicate's reset half, ridden beside
// `resolveLifecycleTrigger` at the `turn_start` hook.
export { resolveAttackOrdinalReset } from "./encounter/resolve";
export type { ResolveAttackOrdinalResetArgs } from "./encounter/resolve";
// The Trample-sweep-spent reset (RAW "1/turn") — ridden beside `resolveAttackOrdinalReset` at the
// SAME `turn_start` hook, deliberately turn- not round-scoped (see its own doc: an Elite's extra
// activations must not starve a later turn's own trample sweep).
export { resolveTrampleSweepReset } from "./encounter/resolve";
export type { ResolveTrampleSweepResetArgs } from "./encounter/resolve";
// The `modifier_consume_resource_on_apply` cap reset, ridden beside `resolveLifecycleTrigger` at
// the `round_start` hook.
export { resolveResourceCapReset } from "./encounter/resolve";
export type { ResolveResourceCapResetArgs } from "./encounter/resolve";
// The granted-action-allowance reset — a `grant_action_allowance` DSL atom's reset half, ridden
// beside `resolveAttackOrdinalReset` at the `turn_start` hook.
export { resolveGrantedActionAllowanceReset, resolveFreeActionUseReset } from "./encounter/resolve";
export type { ResolveGrantedActionAllowanceResetArgs } from "./encounter/resolve";
export { resolveStabilize, stabilizeSteps, EXPOSED_STATUS, STABILIZE_CLEARABLE_CONDITIONS } from "./encounter/stabilize";
export type { StabilizeChoice, ResolveStabilizeArgs } from "./encounter/stabilize";
export { resolveOvercharge, overchargeHeatForStep, overchargeStep } from "./encounter/overcharge";
export { rerollPromptId } from "./encounter/selfCheck";
export type { ResolveOverchargeArgs } from "./encounter/overcharge";
export { grantOvershieldStep, absorbIntoOvershield, overshieldValue } from "./encounter/overshield";
export type { GrantOvershieldArgs, AbsorbOvershieldArgs } from "./encounter/overshield";

// ── saves-as-resolution-command — `save_ends` turn-start re-saves ──────────────────
export { resolveSaveEnds, SAVE_ENDS_DC } from "./encounter/saves";
export type { SaveEndsResult } from "./encounter/saves";

// ── The two-roll contested-check resolution ────────────────────────────────────────
export { resolveContest, compareContestRolls } from "./encounter/contest";
export type { ResolveContestArgs, ContestOutcome, ContestSide, ContestComparison } from "./encounter/contest";
export type {
  InputSource,
  ResolveResult,
  Resolved,
  NeedsDecision,
  DecisionOption,
  EffectsConfig,
} from "./encounter/resolve";

export {
  freezeWeaponProfile,
  weaponProfileId,
  parseDamageVal,
  normalizeDamageType,
  normalizeWeaponType,
  tierNotationVal,
  freezeNpcWeapon,
  freezeDisplayFeatures,
  isNpcWeaponFeature,
  freezeTagRefs,
  sidearmFightAllowance,
} from "./encounter/weaponProfile";
export type { RawWeapon, RawNpcFeature } from "./encounter/weaponProfile";

// ── Pilot Reload ────────────────────────────────────────────────────────────────────
export { checkReloadLegality, reloadSteps } from "./encounter/reload";
export type { ReloadTarget } from "./encounter/reload";

// The area-template kind (Blast/Burst/Line/Cone) a weapon's frozen range carries, `undefined`
// for a single-target weapon — the CLI's `aoe-attack-headline` outcome-line shape word reads
// this off the fired weapon, never re-deriving the area-vs-single-target split resolveAreaAttack
// already computed internally.
export { areaShapeOf } from "./encounter/resolve/area";

// Display-tier weapon+mod profile composition — the roster/display read of a (possibly modded)
// weapon's damage/range/tags. **The combat resolver does NOT read it.**
export { resolveWeaponProfile } from "./weaponProfileResolve";
export type {
  ResolvedWeaponProfile,
  ProfileDamage,
  ProfileRange,
  ProfileTag,
} from "./weaponProfileResolve";

// ── Heat & structure/stress consequence tables (hardcoded resolver logic) ──────────
export {
  resolveOverheating,
  resolveStructureDamage,
  resolveDamageCascade,
  resolveHeatCascade,
  MELTDOWN_RESOURCE,
  systemTraumaPromptId,
  isSystemTraumaPromptId,
  firstValidSystemTraumaOption,
} from "./encounter/tables";
export type { TableResult } from "./encounter/tables";

// ── The structure-loss INTERCEPTION window (not an event family — `decisions/0112` §1) ────
// Consulted inside `resolveDamageCascade` between the structure point being marked and the
// Structure Damage table being rolled. `STRUCTURE_INTERCEPT_OFFERS` is exported for the pack-tier
// drift pin that holds a built-in offer's effect against its authored clause.
export {
  gatherStructureIntercept,
  structureInterceptPromptId,
  isStructureInterceptPromptId,
  STRUCTURE_INTERCEPT_OFFERS,
  INTERCEPT_USE_OPTION,
  INTERCEPT_SAVE_OPTION,
} from "./encounter/structureIntercept";
export type {
  StructureInterceptContext,
  StructureInterceptOffer,
  StructureInterceptOutcome,
  StructureInterceptResult,
  StructureInterceptSpec,
} from "./encounter/structureIntercept";

// ── Action economy (enforcement) + reactor meltdown (countdown tick + blast) ────────
export {
  intentCost,
  checkBudget,
  reactionsLeft,
  checkOverwatchRange,
  checkAttackRange,
  checkAttackLoS,
  checkWeaponMode,
  checkSuperheavySkirmish,
  checkActivateSiteRange,
  checkActivateUnitReach,
  checkAttackCellRange,
  checkAttackCellLoS,
  checkRamSize,
  checkAttackStance,
  checkTechRange,
  checkBarrageOpener,
  checkBarrageContinuation,
  checkFullTechOpener,
  checkFullTechContinuation,
  hasLegalBarrageContinuation,
  hasLegalSkirmishContinuation,
  weaponAttackCount,
  barrageLoadout,
  isRiderShot,
  pairedAuxRiderOf,
  hasEligibleSkirmishRider,
  isAttackLockContinuation,
  checkBarrageCommit,
  checkStopBarrageAsSkirmish,
  mountKeyOf,
  attackMounts,
  weaponFireBlock,
  lockPairingBlock,
  checkStabilizeLegality,
  checkBootUpLegality,
  checkSelfDestructLegality,
  checkOverchargeLegality,
  checkEngageCompConLegality,
  checkTakeBackCompConLegality,
  hasCompConSystem,
  actionIdForIntent,
  actionIdForAttackLike,
  checkActionUseLegality,
  canStillUseAction,
  checkActionAvailable,
  checkGrantedActionLegality,
  isProtocolAction,
  isTurnVirgin,
  checkAttackWeapon,
  checkWeaponRecharge,
  checkProfileByState,
  featureState,
  clauseCapState,
  checkLoaded,
  checkLimited,
  checkOrdnanceWindow,
  checkOrdnance,
  checkOrdnanceEngagement,
  COVERING_FIRE_ACTION,
  COVERING_FIRE_MARK_STATUS,
  COVERING_FIRE_REACTION,
  checkCoveringFireCast,
  hasCoveringFireMarkFrom,
  isHeavyRangedWeapon,
  ANTI_MATERIEL_RIFLE_ID,
  IMPENDING_THREAT_SHOT_STATUS,
  MOVING_TARGET_SHOT_STATUS,
  SUPPRESS_SHOT_STATUS,
  SUPPRESSED_STATUS,
  REACTION_SHOT_GRANTS,
  reactionShotGrant,
  reactionShotGrantFor,
  DEFAULT_THREAT_RANGE,
  QUICK_TECH_ACTIVATE_IDS,
  PREPARABLE_ACTION_IDS,
  isAttackShapedHeld,
  isGrantedActionHeld,
  checkPreparableHold,
  checkActorStatusLegality,
  checkReactionStatusLegality,
  checkJammedBenefitLegality,
  legalTechAttackWeaponIds,
} from "./encounter/economy";
export type {
  IntentCost,
  BudgetVerdict,
  CheckOverwatchRangeArgs,
  CheckAttackRangeArgs,
  CheckAttackLoSArgs,
  CheckAttackCellRangeArgs,
  CheckAttackCellLoSArgs,
  CheckTechRangeArgs,
  ActionIdCtx,
  CheckActionUseLegalityArgs,
  ActionGrain,
  CheckActionAvailableArgs,
  CheckGrantedActionLegalityArgs,
  CheckAttackWeaponArgs,
  CheckWeaponRechargeArgs,
  CheckLoadedArgs,
  CheckLimitedArgs,
  CheckOrdnanceArgs,
  CheckOrdnanceEngagementArgs,
  CheckActorStatusLegalityArgs,
  IsRiderShotArgs,
  CheckBarrageCommitArgs,
  CheckStopBarrageAsSkirmishArgs,
  AttackMount,
  WeaponFireBlockArgs,
  BarrageLockAfter,
  IsAttackLockContinuationArgs,
  FeatureState,
  FeatureStateArgs,
} from "./encounter/economy";
export {
  resolveMeltdownTick,
  resolveMeltdownBlast,
  meltdownDue,
  selfDestructSteps,
  MELTDOWN_BLAST_RANGE,
  MELTDOWN_BLAST_DICE,
  MELTDOWN_SAVE_DC,
} from "./encounter/meltdown";
export type { MeltdownResult } from "./encounter/meltdown";
// Recharge (RAW Core p.281): the start-of-turn tick that clears a discharged `tg_recharge`-tagged
// weapon (a single d6 covering every discharged item).
export { resolveRecharge } from "./encounter/recharge";
export type { RechargeResult } from "./encounter/recharge";
export { combatantRange, combatantCellRange } from "./encounter/effects/spatialAnswerer";
// The measure/sight fold `lvtt encounter measure`, `lvtt encounter los` and the board's Measure tool share.
export { measureBetween, losBetween } from "./encounter/effects/measure";
export type { Measure, MeasureArgs, MeasureEnd, SightReadout } from "./encounter/effects/measure";
// Mines: the turn-end arm sweep, the post-move trigger predicate, and the ownerless detonation
// burst — three pure functions chained at the SAME two `dangerous-terrain` chain points.
export {
  resolveMineArmSweep,
  resolveMineExpiry,
  resolveMineTriggers,
  resolveMineDetonation,
  resolveMineDetection,
  resolveMineDisarm,
  checkMineDisarmLegality,
  checkMineDetonateLegality,
  MINE_TRIGGER_RANGE,
  MINE_SYSTEMS_DC,
} from "./encounter/mine";
export type { MineDetonationResult, MineCheckResult, MineCheckVerdict, ResolveMineDisarmArgs } from "./encounter/mine";
// The bulldoze sweep: a Terraforming rig smooths the cells its footprint swept along the committed
// path and runs over everything spawned in the band.
export { bulldozeSweep, isTerraforming } from "./encounter/bulldoze";
export type { BulldozeSweepArgs, BulldozeSweepResult } from "./encounter/bulldoze";
// The trample crossing sweep: a Trampling mover's committed path union'd against every CHARACTER
// (never object/terrain) it crossed — the set `trampleInto` fires the `"trample"` trigger against,
// once per id, the sibling of the bulldoze sweep above for the narrower Trample marker.
export { trampledCharacterIds, isTrampling } from "./encounter/trample";
// Deploy placement legality: the adjacent-free-cell gate `deploy_drone`/`deploy_mine` share, plus
// the mine-only "not adjacent to another mine" rule.
export { checkDeployPlacement, checkMineAdjacency, legalDirectedDeployCells, checkDirectedDeployPlacement, legalAreaDeployCells, legalSensorsDeployCells } from "./encounter/deploy";
export type { LegalDirectedDeployCellsArgs, CheckDirectedDeployPlacementArgs, LegalAreaDeployCellsArgs, LegalSensorsDeployCellsArgs, DeployPlacement } from "./encounter/deploy";
export type { DeployVerdict, CheckDeployPlacementArgs } from "./encounter/deploy";
// Backswing Cut follow-up reservations: the intent-free derivation both the room's cash-in wall
// and the frontend affordance read.
export { backswingExcludedPartnerRefusal, liveBackswingReservations } from "./encounter/backswing";
// Post-move spatial-relation recomputers: the observer chain the post-`move_token` hook runs.
export {
  MOVE_LISTENER_RECOMPUTERS,
  SETTLE_RECOMPUTERS,
  engagementRecomputer,
  jockeyRecomputer,
  grappleRecomputer,
  grappleDominanceSyncRecomputer,
  // The post-move Hidden-reveal sweep, **last in the chain** — it reads final post-drag/jockey
  // positions.
  hiddenRevealRecomputer,
  ENGAGED_STATUS,
  isEngagedWith,
} from "./encounter/spatialRecompute";
export type { SpatialRecomputer, MoveContext } from "./encounter/spatialRecompute";
// Post-attack lifecycle observers: `attack_resolved`'s rules (`ATTACK_RESOLVED_RULES`), run after an
// attack/forced-save commits (reveal-on-attack).
export {
  revealOnAttackObserver,
  // The `set_door_state` OPEN chain reuses this EXACT observer — never a duplicated loop.
  // `AttackContext` carries an `attacker` field this observer never reads, so that caller hands it
  // any id.
  coverDestroyedObserver,
  // The full-sweep grapple dominance/Immobilized sync, fired after every attack/forced-save
  // resolution so the
  // `act_grapple` on-hit bind stamps the smaller party's provenance-marked Immobilized.
  grappleDominanceObserver,
} from "./encounter/attackObservers";
export type { AttackObserver, AttackContext } from "./encounter/attackObservers";
// Wreck conversion: a pure, dice-free rules function computing which destroyed mechs/NPCs convert
// right now — unplace + wreck for an ordinary kill, unplace WITHOUT a wreck for a Vaporized carrier
// (nothing remains). The referee's destroy-consequence chain composes the actual
// `batch[apply_resolved, add_combatant…]` command from its output.
export {
  resolveWreckConversions,
  destroyedConversionKind,
  eligibleForWreck,
  wreckIdFor,
  VAPORIZED_STATUS,
  WRECK_OBJECT_PROFILE,
} from "./encounter/wreckConversion";
export type { WreckConversion } from "./encounter/wreckConversion";
// Built-in reaction registry: the prompting, pre-commit interception window (Brace). The backend
// cross-actor seam reads recorded
// reaction answers off the intent's `choices` via these helpers — routing the prompt to the
// defender + GM, attributing the answer to the named source, and riding the answered prompt id
// on the resolution broadcast for stale-modal auto-dismiss.
export {
  REACTION_OFFERS,
  REGISTRY_CONSUMED_TRIGGER_POINTS,
  BRACED_STATUS,
  isReactionPromptId,
  reactionDefenderId,
  reactionPromptId,
  reactionAvailable,
  DECLINE_OPTION,
} from "./encounter/reactionRegistry";
// The attack outcome's listeners: its replacements (Hunker Down, Barrel Roll, Valiant Aid) and the
// reactions to it (Turret Attack, Ace's Acrobatics, the bystanders). Exported so an entry test can
// prove a REAL overlay entry reaches them, as `reactionRegistry`'s exports do for the damage window.
export {
  outcomeReactions,
  outcomeReplacements,
  TO_HIT_ACCEPT_OPTION,
  TO_HIT_DECLINE_OPTION,
} from "./encounter/toHitReactionRegistry";
export type { ToHitReactionContext, ToHitReactionOutcome } from "./encounter/toHitReactionRegistry";
// Test support: the outcome's listeners consulted outside a resolution, for entry tests that pin an offer's gates.
export { consultOutcome, consultReactions } from "./encounter/outcomeListeners.testing";
// Movement checkpoint-consumer registry — the `REACTION_OFFERS` sibling for the pre-move
// interception window. `gatherMoveCheckpoint` is the pure gather the `request_move` pre-apply pass
// consults; `moveCheckpointPromptId`/`isMoveCheckpointPromptId`/`moveCheckpointWatcherId` are the
// backend's cross-actor attribution seam (mirroring the reaction registry's own
// `isReactionPromptId`/`reactionDefenderId`). `MOVE_CHECKPOINT_CONSUMERS`' one member is
// `OVERWATCH_CHECKPOINT_CONSUMER`, the built-in offer-to-fire Overwatch consumer.
export {
  MOVE_CHECKPOINT_CONSUMERS,
  gatherMoveCheckpoint,
  // The sorted offer list the gather consults, for a read-only move forecast.
  compileMoveCheckpointOffers,
  moveCheckpointPromptId,
  isMoveCheckpointPromptId,
  moveCheckpointWatcherId,
  checkpointMoverId,
  // The consumer-id discriminator sibling to `moveCheckpointWatcherId` — lets a routing consumer
  // (the AI prompt policy) tell one
  // registered `MoveCheckpointConsumer` apart from another off the shared `move_checkpoint:`
  // prompt-id shape.
  moveCheckpointConsumerId,
  OVERWATCH_CHECKPOINT_CONSUMER,
  OVERWATCH_CHECKPOINT_ID,
  OVERWATCH_TAKE_OPTION,
  OVERWATCH_DECLINE_OPTION,
  // The authored move-checkpoint reaction-offer compiler's public symbols — mirrors the Overwatch
  // exports just above. An entry test proving reachability off a REAL shipped status entry (rather
  // than a synthetic fixture) needs these through the public barrel, the same way it needs
  // `resolveMoveTrigger`/`SEED_OVERLAY`.
  AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER,
  AUTHORED_MOVE_REACTION_ID,
  MOVE_REACTION_TAKE_OPTION,
  COVERING_FIRE_SPLIT_ID,
  SPLIT_OPTION_PREFIX,
  splitOptionId,
  splitMoveAnswer,
  MOVE_REACTION_DECLINE_OPTION,
} from "./encounter/checkpointRegistry";
export type { MoveCheckpointContext, MoveCheckpointOffer, MoveCheckpointConsumer } from "./encounter/checkpointRegistry";
// The observed-move window: a watcher's reaction to another character's movement (Rapid Response).
export { OBSERVED_MOVE_ACCEPT_OPTION, OBSERVED_MOVE_DECLINE_OPTION, REACTION_BOOST_STATUS, REACTION_GRAPPLE_STATUS, REACTION_MOVES, heldReactionMove, isObservedMoveClause, nextObservedMoveReaction, observedMovePromptId, pendingReactionMove, reactionMoveLandings } from "./encounter/observedMove";
export type { ObservedMove, ObservedMoveReaction, ReactionMove } from "./encounter/observedMove";
// Which of a watcher's weapons reach a target for Overwatch, and from how far: the Overwatch offer
// reads it for eligibility and its prompt, the browser's take flow for preselecting and greying cards.
export { overwatchWeaponThreats, overwatchReachAt, overwatchReachOf, formatOverwatchReach } from "./encounter/overwatchReach";
export type { OverwatchReach, OverwatchWeaponThreat } from "./encounter/overwatchReach";
// The read-only move forecast over that offer list plus engagement: the drag callout and `forecast-move` read it.
export { forecastMove, isRefusedForecast, moveForecastText, MOVE_FORECAST_COPY } from "./encounter/moveForecast";
export { couldReachNextTurn, longestReach } from "./encounter/nextTurnReach";
export { forecastAreaAttack, forecastAttack, toHitChance } from "./encounter/attackForecast";
export { SHIELD_DOME } from "./encounter/resolve/attackModifiers";
export type { ForecastAttackArgs } from "./encounter/attackForecast";
// The forecast as one viewer reads it: masked, with its display rows. The hover panel and `forecast-attack` both format through it.
export { viewAttackForecast, attackForecastRows, miniForecast, signedTight, FORECAST_COPY, FORECAST_UNKNOWN_TEXT } from "./encounter/attackForecastView";
export type { AttackForecastView, AttackForecastRows, MiniForecast, ForecastContributionRow, ForecastDependsOn, ForecastViewer } from "./encounter/attackForecastView";
export type { MoveForecast, MoveForecastEntry } from "./encounter/moveForecast";
// The headless referee's plan/executor type contract — the shape every referee entry point
// returns and `encounterRoom.ts` consumes. The scratch-history executor those build on
// (`createScratchExecutor`) is deliberately NOT re-exported here: it's an internal primitive only
// `packages/rules/src/encounter/referee/**` itself needs to reach for (see
// `refereeBoundary.pin.test.ts` — it, not the package root, is what confines reducer-driving).
export type {
  RefereeCtx,
  RefereePlanEntry,
  RefereeNeedsDecision,
  RefereeRejection,
  RefereePlan,
} from "./encounter/referee/types";
// `refereeIntent` — the referee for the room's generic `resolve()`/`resolveActivate()` intent
// flow (standard/reaction attack,
// tech/full-tech, activate, barrage, stabilize, overcharge). `backend/src/encounterRoom.ts`'s
// `resolveIntentAfterReveal` calls this after its own shared gate ladder + bespoke-intent
// dispatch, then walks the returned plan through its real history.
export { refereeIntent, isResolutionBroadcastRider, createIntentLoop, type IntentLoop } from "./encounter/referee/refereeIntent";
export type { ActionDeclaredEvent, Cause, EventLoop, Happened, KernelEvent } from "./encounter/events/loop";
// `refereeForce` — the GM override's door (`decisions/0209`): a `gm_force` skips the legality half
// and the room's ladder, runs a structural check, then the same resolution half under the forced
// spend policy.
export { refereeForce, isForceableIntent, type ForceableIntent } from "./encounter/referee/refereeForce";
export type {
  GenericResolutionIntent,
  RefereeIntentCtx,
  ReleaseContext,
  ResolutionBroadcastRider,
} from "./encounter/referee/refereeIntent";
// `refereeSelfAction` — the referee for the seven self-gating, no-interactive-dice bespoke
// intents (Hide/force-Hide,
// Disengage, Shut Down, Boot Up, Engage COMP/CON, Self-Destruct, End Attack), each routed off
// BEFORE the shared gate ladder `refereeIntent`'s generic path sits behind. See that file's
// header for why this is a sibling entry point rather than a `refereeIntent` branch.
export { refereeSelfAction } from "./encounter/referee/refereeSelfAction";
export type { SelfActionIntent, RefereeSelfActionCtx } from "./encounter/referee/refereeSelfAction";
// `refereeContestAction` — the referee for the four contest-drawing, no-interactive-dice bespoke
// intents (Search, Grapple break/contest/release), each routed off BEFORE the shared gate ladder
// like `refereeSelfAction`'s seven, but given its OWN entry point + ctx (carrying `dice`) rather
// than widening `refereeSelfAction`'s documented no-dice contract. See that file's header for the
// seam rationale.
export { refereeContestAction } from "./encounter/referee/refereeContestAction";
export type { ContestActionIntent, RefereeContestActionCtx } from "./encounter/referee/refereeContestAction";
// `refereeDeployAction` — the referee for the five drone/mine bespoke intents (Deploy Drone/Mine,
// Detect/Disarm/Detonate Mine), each routed off BEFORE the shared gate ladder like its siblings,
// but given its OWN entry point + ctx (carrying `dice` + an OPTIONAL `compendium` for Deploy
// Mine's `gearId` branch — see
// that file's header for the compendium exception). Deploy Drone/Mine mint a fresh `Combatant`;
// Disarm/Detonate Mine chain `refereeIntent`'s own exported `spawnDestructionConsequences` on a
// kill.
export { refereeDeployAction } from "./encounter/referee/refereeDeployAction";
export type { DeployActionIntent, RefereeDeployActionCtx } from "./encounter/referee/refereeDeployAction";
// `refereeIdentityAction` — the referee for the six PRE-LADDER pilot↔mech identity intents (Mount,
// Jockey, Jockey menu, Shake Off, Ride, Ride-Dismount), each routed off BEFORE the shared gate
// ladder like its siblings, and given its OWN entry point + ctx (carrying `dice` for
// Jockey/Jockey-Menu/Shake-Off's own draws).
// See that file's header for why it's separate from `refereeSharedGateAction` (the OTHER three
// identity verbs, dispatched AFTER the shared ladder).
export { refereeIdentityAction } from "./encounter/referee/refereeIdentityAction";
export type { IdentityActionIntent, RefereeIdentityActionCtx } from "./encounter/referee/refereeIdentityAction";

// GM-adjudicated damage — the fifth self-gating bespoke entry point, and the only one with no
// actor (the GM is the source). See `refereeGmDamage.ts`'s header for why it enters the damage
// path one level above every other non-attack consumer.
export { refereeGmDamage, GM_DAMAGE_MAX } from "./encounter/referee/refereeGmDamage";
export type { GmDamageIntent, RefereeGmDamageCtx } from "./encounter/referee/refereeGmDamage";
// `refereeSharedGateAction` — the referee for the three POST-LADDER pilot↔mech identity intents
// (Dismount, Eject, Reload),
// dispatched AFTER the room's shared budget/once-per-turn-ledger/granted-activate/actor-status/
// mid-attack-lock gate ladder has ALREADY run (so a Stunned/Shut-Down mech may still
// Dismount/Eject, RAW p.78) — the one bespoke entry point that is NOT self-gating. See that
// file's header for the full seam rationale and why it must never re-run the shared ladder.
export { refereeSharedGateAction } from "./encounter/referee/refereeSharedGateAction";
export type { SharedGateActionIntent, RefereeSharedGateActionCtx } from "./encounter/referee/refereeSharedGateAction";
// `refereeMove` — the referee for the room's `request_move` PLAY-mode voluntary-movement path: the
// pre-apply movement-checkpoint gather, the authored `on_move` bus point, and the `move_token`
// command's own
// post-move hook chain (recomputers/dangerous-terrain/mine-triggers). The ONE entry point that can
// return applied entries alongside a `rejection` (an `on_move` clause commits before `move_token`
// itself re-validates and can reducer-reject) — see that file's header for the three plan shapes.
export { refereeMove } from "./encounter/referee/refereeMove";
export type { RefereeMoveCtx } from "./encounter/referee/refereeMove";
// `refereeCommand` — the referee for the room's raw command/hook path: the three turn-lifecycle
// commands (`activate_unit`/`end_turn`/`end_round`), the movement family
// (`move_token`/`teleport_token`/`place_token`), and the misc single-hook commands
// (`boost`/`prepare`/`set_door_state`). See that file's header for the fixed hook-chain order, the
// `end_turn`/`move_token` pre-apply captures, and `prepare`'s own pre-apply legality gate.
export { refereeCommand } from "./encounter/referee/refereeCommand";
export type { RefereeHookedCommand, RefereeCommandCtx } from "./encounter/referee/refereeCommand";
// `refereeEndTurn` — the referee for the room's `request_end_turn` PLAY-mode counterpart to the
// raw `end_turn` command (`silent-equipment-autopick` Phase 4, `decisions/0164` Decision 2): it
// synthesizes the unchanged `end_turn` command and drives `refereeCommand`'s SAME `driveEndTurn`
// chain inside a `try`, turning a hazard's `NeedsDecisionSignal` into a halted `RefereePlan`.
export { refereeEndTurn } from "./encounter/referee/refereeEndTurn";
export type { RefereeEndTurnCtx } from "./encounter/referee/refereeEndTurn";
// The dispatch classification — the ONE exported source of truth for "which ops are
// `refereeCommand`-hooked / composed by `refereeIntent`'s generic tail". Every consumer
// (`backend/src/refereeDifferential.test.ts`, `packages/ai/src/directRefereeHandle.ts`) imports it
// from here rather than hand-copying the lists.
export { HOOKED_COMMAND_TYPES, GENERIC_INTENT_TYPES } from "./encounter/referee/dispatchClassification";
// Shared pure predicates over a resolution's own recorded steps — used by both the room's
// remaining hand-chain hooks and `refereeIntent`'s generic composition.
export { stepsCombatantIds, stepsLandDestroy, stepsMovePosition } from "./encounter/resolutionSteps";
// Hide action rules core: the cover auto-check the gameplay Hide is gated by, the Hide
// resolution's grounded steps, and the shared clear-Hidden step builder.
export { checkHideCover, hideSteps, clearHiddenSteps, revealExposedHiddenSteps } from "./encounter/hide";
// Disengage action rules core: the Full action's single grounded step (no legality gate — RAW
// attaches no precondition to Disengage).
export { disengageSteps } from "./encounter/disengage";
// Shut Down / Boot Up action rules core (Core p.71-72): Shut Down's grounded steps (Cool + end
// tech-caused statuses + the composite status),
// Boot Up's single `status_remove`, and a thin `isShutDown` readability wrapper.
export { shutDownSteps, bootUpSteps, isShutDown } from "./encounter/shutdown";
// Engage COMP/CON action rules core (RAW Core p.71): the protocol's single grounded step
// (marker-only — no legality gate here, `economy.ts`'s
// `checkEngageCompConLegality` owns the "carries a cascade-immune AI system (tg_ai+tg_no_cascade)" /
// "not already Engaged" wall).
export { engageCompConSteps, takeBackCompConSteps } from "./encounter/engageCompCon";
// The pilot bridge: Dismount/Eject/Mount — legality checks, the bridge-spawned pilot minter, the
// mech-side recorded step lists, and the destroy-consequence pilot-ejection sweep.
export {
  dismountedPilotIdFor,
  checkDismountLegality,
  checkEjectLegality,
  checkMountLegality,
  spawnDismountedPilot,
  dismountSteps,
  ejectSteps,
  mountSteps,
  resolvePilotEjections,
  pilotFootprintFits,
  type BridgeVerdict,
  type PilotEjection,
} from "./encounter/pilotBridge";
// Search action rules core: the line-of-sight precondition the gameplay Search is gated by
// (Sensors range reuses `checkTechRange`; the contest itself is
// `resolveContest`, the reveal is `clearHiddenSteps` — both already exported above).
export { checkSearchLoS, checkTechLoS } from "./encounter/search";
// Grapple action rules core: the partner lookup + break/release legality gates + the shared
// clear-both step builder both `request_grapple_break` and
// `request_grapple_release` (forced or not) consume (the contest itself is
// `resolveContest`, already exported above). Also the dominance marker + its one derived owner +
// the full-sweep Immobilized sync that `grappleDominanceObserver`/`grappleDominanceSyncRecomputer`
// wrap (both exported above).
export {
  GRAPPLED_STATUS,
  GRAPPLE_DOMINANCE_STATUS,
  grapplePartner,
  grappleDominantOf,
  checkGrappleBreakLegality,
  checkGrappleReleaseLegality,
  checkGrappleContestLegality,
  grappleClearSteps,
  grappleReleaseSteps,
  grappleImmobilizedSyncSteps,
} from "./encounter/grapple";
// Jockey rider-attachment rules core: the asymmetric Jockeying/Jockeyed partner lookups, the
// attach/menu/shake-off legality gates, and the
// grounded step builders (the contest itself is `resolveContest`, already exported above;
// Shred/Damage's cascades are `resolveHeatCascade`/`resolveDamageCascade`, also above).
export {
  JOCKEYING_STATUS,
  JOCKEYED_STATUS,
  RIDING_STATUS,
  RIDDEN_STATUS,
  jockeyPartner,
  jockeyedRiderOf,
  ridePartner,
  checkJockeyLegality,
  checkJockeyMenuLegality,
  checkShakeOffLegality,
  checkRideLegality,
  checkRideDismountLegality,
  jockeyAttachSteps,
  jockeyDetachSteps,
  rideAttachSteps,
  rideDetachSteps,
  rideDismountSteps,
  distractSteps,
} from "./encounter/jockey";
export { beginRodeoSteps, checkRodeoLegality, endRodeoSteps, rodeoPair } from "./encounter/rodeo";
export type { RodeoStatus } from "./encounter/rodeo";
export type { JockeyVerdict } from "./encounter/jockey";
// Flat-damage armor mitigation (`resolve/damage.ts`'s "CALCULATING DAMAGE" order), exported for
// a non-attack flat-damage consumer outside the attack pipeline (Jockey's Damage menu option) to
// reuse rather than re-derive.
export { mitigate } from "./encounter/resolve";
export type { MitigateArgs } from "./encounter/resolve";
// Exposed's physical-damage-type gate (`resolve/attack.ts`'s internal `doublePhysical` fold — kinetic/
// energy/explosive only, RAW Core p.78) — exported so the AI evaluator can widen its own
// damage-side fold to Exposed's doubling without re-deriving which types count as "physical."
export { isPhysical } from "./encounter/resolve";

// ── effects engine E2 — atom interpreter + taxonomy wiring ──────────────────────
export type {
  EffectAtom,
  AddStatusAtom,
  RemoveStatusAtom,
  AddResourceAtom,
  SetResourceAtom,
  ExtraDamageAtom,
  AddHeatAtom,
  SetHpAtom,
  RevealAtom,
  ForceSaveAtom,
  SkillCheckAtom,
  SaveCheckRoll,
  RollAtom,
  IfAtom,
  ChooseAtom,
  ChooseOption,
  SelectProfileAtom,
  BuiltinAtom,
  AtomActorRef,
  ModifierEffect,
  ModifierContribution,
  ImmunityScope,
  ImmunitySourceGate,
  TriggeredEffect,
  ActionEffect,
  SelectEffect,
  EffectEntry,
  OverlayEntry,
  RuledNarrative,
  Predicate,
  PredicateContext,
  EffectContext,
  InterpretResult,
  ChoiceSource,
  Handler,
  HandlerSource,
  FireContext,
  FireResult,
  LifecycleEvent,
  ModifierContributionSum,
  BoundModifier,
  Bindings,
  TemplateValue,
  LoadedOverlay,
  GatheredAction,
  CoverageTier,
  UnmetAtom,
  UnmetStep,
  OpUsage,
  ClauseCoverage,
  CoverageReport,
  ReachabilityKind,
  EntryCarrierVerdict,
  VerifyEntryCarrierArgs,
  BuiltinClassification,
  BuiltinLedgerEntry,
  InertTrigger,
  SidecarManifest,
  SidecarFiles,
  ParsedSidecar,
  SidecarEntryRejection,
  SidecarExportMeta,
  PackDefinition,
  PackMeta,
  AttackFacts,
  Choice,
  Status,
  MissingOverlayRef,
  LoadSidecarArgs,
  LintSeverity,
  LintFinding,
  MechanizationVerdict,
  MechanizationBasis,
  MechanizationDetail,
  AccountedNarrative,
} from "./encounter/effects";
export {
  evaluatePredicate,
  resolveActorId,
  GM_DECIDER,
  gmRulingPromptId,
  interpretEffect,
  recordedChoices,
  promptingChoices,
  NeedsDecisionSignal,
  // The single mint/parse/corroboration seam for the direction-halt promptId namespaces (mirrors
  // `isReactionPromptId`/`reactionDefenderId` and
  // `isMoveCheckpointPromptId`/`moveCheckpointWatcherId` just below): `moveTowardPromptId`/
  // `forcedMoveTowardPromptId` MINT the two deterministic promptId shapes
  // `interpretMoveSelfTowardTarget`/`interpretForcedMove` raise their halts with;
  // `pendingDirectionDecision` is the backend's non-forgeable corroboration read (against the
  // `PendingDecisionLedger`'s decider cache) — never hand-reconstruct one of these prompt ids.
  moveTowardPromptId,
  deployObjectSitePromptId,
  placeAdjacentPromptId,
  teleportPromptId,
  moveSpacesPromptId,
  involuntaryHeadingPromptId,
  aimPromptId,
  moveTowardMoverId,
  forcedMoveTowardPromptId,
  forcedMoveTowardChooserId,
  pendingDirectionDecision,
  fireTrigger,
  staticHandlers,
  statusCleanupSteps,
  areaCleanupSteps,
  foldModifiers,
  attackPredicateContext,
  loadOverlay,
  mergeOverlays,
  bindEntry,
  isTemplatePlaceholder,
  gatherHandlers,
  gatherModifiers,
  gatherStatusHandlers,
  gatherHandlersForLostStatus,
  gatherWeaponModifiers,
  gatherActions,
  selectProfileByState,
  stateSelectedProfile,
  carriesOverlayStatus,
  IMPAIRED,
  LOCK_ON,
  SHREDDED,
  EXPOSED,
  STUNNED,
  IMMOBILIZED,
  SLOWED,
  PRONE,
  JAMMED,
  ENGAGED,
  DANGER_ZONE,
  DOWN_AND_OUT,
  SHUT_DOWN,
  BIOLOGICAL,
  HIDDEN,
  INVISIBLE,
  INTANGIBLE,
  INVADE,
  LOCK_ON_ACTION,
  SCAN,
  TAG_AP,
  TAG_ACCURATE,
  TAG_RELIABLE,
  TAG_OVERKILL,
  TAG_LIMITED,
  TAG_KNOCKBACK,
  SEED_ENTRIES,
  SEED_OVERLAY,
  seedHandlers,
  seedModifiers,
  seedWeaponModifiers,
  // `seedPilotModifiers`/`gatherConferredModifiers`/`combatantEffectIds`: the pilot-effect +
  // adjacent-ally-confer modifier sources `resolve/attackModifiers.ts`'s attacker/target folds gather alongside
  // `seedModifiers`/`seedWeaponModifiers`
  // — exported so a caller composing the SAME full fold outside the resolver (never a re-derived
  // partial fold) can reach all four sources, not just the status/weapon-tag two.
  seedPilotModifiers,
  gatherConferredModifiers,
  combatantEffectIds,
  immuneToTechAction,
  foldedResistance,
  immuneToDamage,
  statusBlockedByImmunity,
  hasBlanketImmunity,
  immuneToInvoluntaryMovement,
  smallerCharacterImmunity,
  smallerCharacterImmunityWarning,
  alliedCoverCells,
  deniesSoftCover,
  grantsSoftCover,
  cannotMakeAttacks,
  attackStance,
  classifyClause,
  coverageReport,
  renderCoverage,
  reachabilityKindOf,
  REACHABLE_TRIGGER_POINTS,
  REACHABLE_MODIFIER_FACETS,
  verifyEntryCarrier,
  BUILTINS_LEDGER,
  renderBuiltinsLedger,
  inertTriggeredClauses,
  renderInertTriggers,
  lintEntryLocal,
  lintCorpusLocal,
  lintCorpusGlobal,
  HARDCODED_ENGINE_STATUS_NAMES,
  PredicateSchema,
  EffectAtomSchema,
  EffectEntrySchema,
  OverlayEntrySchema,
  SCHEMA_ATOM_OPS,
  parseOverlayEntry,
  IMPLEMENTED_ATOM_OPS,
  IMPLEMENTED_PREDICATE_OPS,
  FOLDED_MODIFIER_FACETS,
  RECORDED_TAG_RIDERS,
  UNMET_STEP_DEMANDS,
  SIDECAR_FORMAT_VERSION,
  OVERLAY_SCHEMA_VERSION,
  ATOM_VOCAB_VERSION,
  MANIFEST_FILE,
  OVERLAY_DIR,
  INTRINSIC_ACTION_PREFIX,
  INTRINSIC_STATUS_NAMES,
  MissingOverlayContentError,
  canonicalJson,
  slugifyEntityId,
  describeZodError,
  definePack,
  VAL,
  choice,
  status,
  UNTIL_REMOVED,
  and,
  not,
  modifier,
  onAttack,
  onHit,
  push,
  or,
  onStartTurn,
  onEndTurn,
  turnEnd,
  turnStart,
  saveUnlessAlly,
  cap,
  exportSidecar,
  parseSidecar,
  validateSidecarContent,
  partitionSidecarContent,
  requireSidecarContent,
  loadSidecarOverlay,
  loadSidecarChain,
  classifyMechanization,
  isGmRuledNpcFeature,
  NPC_FEATURE_GM_RULED,
  bondmatePlantSteps,
  deployPlantsBondmate,
  mechanizationDetail,
  hasUncoveredMechanicalContent,
  matchesNonOverlayVector,
  MECHANICAL_CONTENT_FIELDS,
  PROFILE_BORNE_TAG_IDS,
  NARRATIVE_ACCOUNTED_FOR,
  gatherInvadeOptions,
  allowMalformedEntry,
  type GatheredInvadeOption,
} from "./encounter/effects";

// Sitrep zone-geometry primitives: the occupancy/control reads the zone-scoring victory predicates
// and the AI eval terms compose.
export { unitsInZone, controlOf } from "./encounter/sitrep/zones";

// Zone CLEARANCE — the terrain-reading sibling of the occupancy primitives above, and the progress
// number the table watches. The
// `clear` sitrep's predicate decides on it; COMBAT.app's sitrep HUD renders it.
export {
  zoneClearance,
  sitrepClearance,
  clearancePercent,
  type ZoneClearance,
  type SitrepClearance,
} from "./encounter/sitrep/clearance";

// Seeded standard sitreps: a RAW-placed default `SitrepConfig` per sitrep type, driving
// `lvtt encounter sitrep set`.
export { seedSitrep, SITREP_ROUND_LIMITS, type SeedSitrepArgs } from "./encounter/sitrep/seed";

// The victory-condition read — **FROZEN signature**, consumed by the autoresolution runner and the
// AI. Unset `sitrep` ⇒ the deathmatch verdict; set ⇒ dispatch by type.
export { sitrepStatus, type SitrepStatus } from "./encounter/sitrep/status";

// The shared side-liveness predicate — "an allegiance has no living actor, where an
// ejected-pilot-still-alive counts." Deliberately a neutral home, not sitrep-specific: the
// autoresolution termination check reuses this directly. **Do not fork a second copy.**
export { livingActors, sideEliminated } from "./encounter/liveness";

// Control's per-round score delta: a pure rules computation over the pre-end-of-round state. The
// `end_round` ISSUER calls this and embeds the result on the command; the domain reducer applies it
// verbatim and never calls `controlOf`/this function itself.
export { controlScoreDelta } from "./encounter/sitrep/scoring";

// The resolution narrator (`resolution-narration` 1.3): the shared story-line + receipt renderer
// off a resolution's recorded `ResolvedStep[]` + `ResolutionAbout` breadcrumb alone (no compendium
// lookup, no live state). Both `ResultCard.tsx` (1.4) and `attackOutcome.ts` (1.5) import this —
// one narrator, one voice, on both surfaces. `displaySourceName` (raw id → display title) is
// exported too: `ResultCard.tsx`'s own `contributionParenthetical` imports it from here rather
// than keeping a second copy.
export { narrateResolution, chainLinks, chainParts, linkCauseName, displaySourceName, segmentAtToHit, DETECT_FAILED_NOTE, detectPassedNote, MINE_DISARMED_NOTE, MINE_DETONATES_NOTE, NO_EFFECT_NOTE } from "./encounter/narrate";
export type { ReceiptRow, NarratedResolution, ChainPart, NameOf as NarrateNameOf } from "./encounter/narrate";
// The attack GLANCE (`comms-attack-reaction-cards` 2.1): the structured per-target summary the
// collapsed COMMS attack card renders, off the same record the narrator reads.
export { summarizeAttackGlance } from "./encounter/narrate";
export type { AttackGlance, GlanceTarget, GlanceChip, GlanceChipKind, GlanceOutcome, GlanceParty, GlanceLink, GlanceReaction } from "./encounter/narrate";
// The verb between a rolled total and its defense or DC (`18 beats EVA 10`), shared by every result card.
export { rollVerdict } from "./encounter/narrate";
export type { RollVerdict } from "./encounter/narrate";
export type { ReactionShotGrant, ReactionShotGrantSpec } from "./encounter/economy";
// The interrupt window: a watcher's reaction that makes the mover give up its move or be attacked (Impending Threat, Moving Target).
export { INTERRUPT_CONSUMER, INTERRUPT_ID, interruptChoicePromptId, interruptOfferPromptId, interruptShotPromptId, settleInterrupts } from "./encounter/moveInterrupts";
