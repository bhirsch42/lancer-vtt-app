/**
 * The `@lancer-vtt/rules` effects engine — the **atom interpreter + taxonomy wiring**. The
 * recipe→record bridge: effect-atoms (the recipe) are interpreted into grounded steps (the
 * record, in `@lancer-vtt/domain`).
 *
 * Surface:
 *   - the atom vocabulary + the three-kind taxonomy (`atoms`);
 *   - the closed predicate language + evaluator with spatial-as-recorded-input (`predicate`);
 *   - the interpreter (`interpret`) — atoms → grounded steps, control-flow vanishes;
 *   - the trigger bus (`triggerBus`) — gather handlers off frozen combatants, in a stable order;
 *   - the duration bus (`durationBus`) — read `expiry`, eager-log `status_remove`;
 *   - modifier folding (`modifiers`) — the passive kind folds into the to-hit math;
 *   - the **entity-overlay loader** (`loader`) — the id-keyed merge + `{VAL}` binding:
 *     `loadOverlay`, `bindEntry`, and the `gather*` seam off frozen combatants'
 *     equipment/statuses/tags;
 *   - the authored seed entries (`seedEntries`) the loader loads + the gather seam
 *     (`seed`) exposing them as `seedHandlers`/`seedModifiers`;
 *   - the **coverage + two-column gap report** (`coverage`) — a read-only static
 *     analysis over the overlay that classifies each clause into a tier (mechanized /
 *     advisory / manual) and lists the gaps in two columns (unmet *atoms* — a cheap new
 *     interpreter case; unmet *steps* — an expensive new grounded primitive). This is the
 *     authoring-harness's input backlog; it changes no resolution behaviour.
 */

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
  ForEachAtom,
  ChooseRandomAtom,
  ChooseFromAreaAtom,
  PlaceAdjacentAtom,
  ForcedAttackAtom,
  ForcedAttackWeaponPick,
  ForcedAttackRequest,
  AreaSelector,
  SelectKind,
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
  ReplacementEffect,
  CostReplacementEffect,
  RollReplacementEffect,
  CheckReplacementEffect,
  ReplacementMatch,
  EffectEntry,
  OverlayEntry,
  RuledNarrative,
} from "./atoms";

export type {
  Predicate,
  AndPredicate,
  OrPredicate,
  NotPredicate,
  HasStatusPredicate,
  ResourcePredicate,
  StatPredicate,
  GmRulingPredicate,
  StatusSourceSpec,
  PredicateActor,
  PredicateContext,
  TriggerEvent,
  AttackEvent,
  TurnEvent,
  RoundEvent,
  ActionEvent,
  MoveEvent,
  AuraEvent,
  AuraMoment,
  SaveEvent,
  StatusEvent,
  DamageEvent,
} from "./predicate";
export { evaluatePredicate, resolveActorId, GM_DECIDER, gmRulingPromptId, gmRulingPrompt, bondmatePlantSteps, deployPlantsBondmate } from "./predicate";

export type {
  TriggerFamily,
  TriggerMatch,
  AttackMatch,
  DamageMatch,
  HeatMatch,
  TrackDamageMatch,
  DestructionMatch,
  StatusMatch,
  SaveMatch,
  ActionMatch,
  MoveMatch,
  AuraMatch,
  StartTurnMatch,
  EndTurnMatch,
  StartRoundMatch,
  EndRoundMatch,
  MatchScalar,
  MatchStringField,
} from "./family";
export { evaluateMatch, matchScalar, matchStringField, attackMatchAdmitsWeapon } from "./family";

export type { EffectContext, InterpretResult, ChoiceSource } from "./interpret";
export { interpretEffect, recordedChoices, promptingChoices, predicateContextFrom, NeedsDecisionSignal } from "./interpret";
// The single mint/parse/corroboration seam for the direction-halt promptId namespaces
// (`move_toward:*`/`forced_move_toward:*`). Never hand-reconstruct one of these ids at a call
// site: the obvious guess (the intent's target) is wrong whenever the mover isn't the target.
export {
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
} from "./interpret";

export { clampHp, hpDeltaStep, heatDeltaStep } from "./hp";

export { pushDestination, nearestFreeAnchor, footprintCells } from "./spatialAnswerer";

export type { AreaActors, EnumerateAreaArgs, EnumerateAreaResult, MovePath } from "./spatialQuery";
export { enumerateArea } from "./spatialQuery";

export type { Handler, HandlerSource, HandlerVector, FireContext, FireResult } from "./triggerBus";
export { fireTrigger, staticHandlers } from "./triggerBus";

export type { ResolutionLedger } from "./resolutionLedger";
export { createResolutionLedger } from "./resolutionLedger";
export { listenersFor, type ListenersForArgs } from "./listeners";

export type { LifecycleEvent } from "./durationBus";
export { statusCleanupSteps, areaCleanupSteps } from "./cleanupListeners";

export type { ModifierContributionSum, BoundModifier } from "./modifiers";
export { foldModifiers, attackPredicateContext } from "./modifiers";

export type { Bindings, TemplateValue, LoadedOverlay, GatheredAction, GatheredInvadeOption, GatherHandlersAtArgs, GatherModifiersAtArgs } from "./loader";
export {
  loadOverlay,
  mergeOverlays,
  bindEntry,
  isTemplatePlaceholder,
  gatherHandlers,
  gatherModifiers,
  gatherModifiersAt,
  gatherStatusHandlers,
  gatherHandlersForLostStatus,
  gatherHandlersAt,
  gatherWeaponModifiers,
  gatherPilotHandlers,
  gatherPilotModifiers,
  combatantEffectIds,
  gatherSystemModifiers,
  gatherSystemHandlers,
  gatherAuraHandlers,
  gatherAreaHandlers,
  mineDeployAtom,
  gatherConferredModifiers,
  gatherActions,
  deployedActionClausesOf,
  bareGrantedId,
  gatherInvadeOptions,
  offeredInvadeOptions,
  selectProfileByState,
  stateSelectedProfile,
  carriesOverlayStatus,
} from "./loader";

export {
  IMPAIRED,
  LOCK_ON,
  BOLSTER,
  SHREDDED,
  EXPOSED,
  BRACED,
  STUNNED,
  IMMOBILIZED,
  FLYING,
  GRAPPLED,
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
  RAM,
  GRAPPLE,
  LOCK_ON_ACTION,
  BOLSTER_ACTION,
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
  seedPilotHandlers,
  seedPilotModifiers,
  seedSystemModifiers,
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
} from "./seed";

export { nonAttackArmor, nonAttackExposed, nonAttackImmune, nonAttackImmuneWarning, nonAttackResistant } from "./nonAttackResistance";
export type { NonAttackArmorArgs, NonAttackResistantArgs } from "./nonAttackResistance";

export type {
  SidecarManifest,
  SidecarFiles,
  ParsedSidecar,
  SidecarEntryRejection,
  SidecarExportMeta,
  MissingOverlayRef,
  LoadSidecarArgs,
} from "./sidecar";
export {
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
  exportSidecar,
  parseSidecar,
  validateSidecarContent,
  partitionSidecarContent,
  requireSidecarContent,
  loadSidecarOverlay,
  loadSidecarChain,
} from "./sidecar";
export {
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
  type PackDefinition,
  type PackMeta,
  type AttackFacts,
  type Choice,
  type Status,
} from "./pack";

export {
  PredicateSchema,
  EffectAtomSchema,
  EffectEntrySchema,
  OverlayEntrySchema,
  SCHEMA_ATOM_OPS,
  parseOverlayEntry,
} from "./schema";
export { allowMalformedEntry } from "./overlayCheck";

export type {
  CoverageTier,
  UnmetAtom,
  UnmetStep,
  OpUsage,
  ClauseCoverage,
  CoverageReport,
  ReachabilityKind,
  ActorBinding,
  BoundRoleProfile,
} from "./coverage";
export {
  classifyClause,
  coverageReport,
  renderCoverage,
  IMPLEMENTED_ATOM_OPS,
  IMPLEMENTED_PREDICATE_OPS,
  FOLDED_MODIFIER_FACETS,
  RECORDED_TAG_RIDERS,
  UNMET_STEP_DEMANDS,
  reachabilityKindOf,
  REACHABLE_TRIGGER_POINTS,
  REACHABLE_MODIFIER_FACETS,
  FAMILY_BOUND_ROLES,
  ACTIVATE_BOUND_ROLES,
} from "./coverage";

export type { EntryCarrierVerdict, VerifyEntryCarrierArgs } from "./entryReachability";
export { verifyEntryCarrier } from "./entryReachability";

export type { BuiltinClassification, BuiltinLedgerEntry } from "./builtinsLedger";
export { BUILTINS_LEDGER, renderBuiltinsLedger } from "./builtinsLedger";

export type { InertTrigger } from "./inertTriggers";
export { inertTriggeredClauses, renderInertTriggers } from "./inertTriggers";

export type { LintSeverity, LintFinding } from "./lint";
export { lintEntryLocal, lintCorpusLocal, lintCorpusGlobal, HARDCODED_ENGINE_STATUS_NAMES } from "./lint";

export type { MechanizationVerdict, MechanizationBasis, MechanizationDetail, AccountedNarrative } from "./mechanization";
export {
  classifyMechanization,
  isGmRuledNpcFeature,
  NPC_FEATURE_GM_RULED,
  mechanizationDetail,
  hasUncoveredMechanicalContent,
  matchesNonOverlayVector,
  MECHANICAL_CONTENT_FIELDS,
  PROFILE_BORNE_TAG_IDS,
  NARRATIVE_ACCOUNTED_FOR,
} from "./mechanization";
