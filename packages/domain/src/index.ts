/**
 * @lancer-vtt/domain — plain-data, JSON-shaped roster types and the persistence
 * migration seam. No behavior beyond migration yet; pilot/mech command variants
 * and the pure reducer land in Lane B.
 *
 * This package depends on `@lancer-vtt/compendium` *types* only (frame/weapon
 * ids it references live in the compendium) and must NEVER depend on
 * `@lancer-vtt/rules` — the dependency graph enforces the raw-vs-computed split:
 * the stat engine imports domain types, never the reverse.
 */

export type {
  PilotId,
  MechId,
  LoadoutId,
  MechSkills,
  LicenseRank,
  SlotData,
  MountData,
  LoadoutData,
  MechData,
  PilotData,
  PrintedMechState,
  NpcWear,
  RosterState,
  PrototypeConfig,
  ChosenDamageType,
  PrototypeRevision,
  PrototypeWeaponType,
} from "./types";
export { CHOSEN_DAMAGE_TYPES, PROTOTYPE_REVISIONS, PROTOTYPE_WEAPON_TYPES } from "./types";

export { CURRENT_SCHEMA_VERSION, emptyRoster, migrate } from "./migrate";
export { resolveActiveMechId } from "./activeMech";
export { squadFullRepairPlan, type SquadRepairEntry } from "./handlers/repair";

// Printed-mech-state helpers (between-encounter attrition + repair) — the pure,
// reference-free logic the roster reducer's repair/commit commands and the spawn/commit
// seam share. The blueprint-derived maxima are NEVER computed here (that's `compute` in
// `@lancer-vtt/rules`); every function takes the maxima in, keeping the raw→computed
// dependency one-way.
export {
  REPAIR_CAP_RESOURCE,
  REPAIR_COST_HP,
  REPAIR_COST_STRUCTURE,
  REPAIR_COST_STRESS,
  REPAIR_COST_ITEM,
  REPAIR_COST_LIMITED,
  EJECT_LOCKOUT_RESOURCE,
  repairCost,
  resolvePrintedMechValues,
  sparsePrintedMechState,
  replenishLimitedUsed,
  CORE_POWER_POOL,
  type RepairTrack,
  type PrintedMechMaxes,
  type PrintedMechValues,
} from "./printedMech";

export type {
  PilotTextField,
  MechSkillKey,
  CreatePilotCommand,
  DeletePilotCommand,
  SetPilotTextCommand,
  SetPilotBackgroundCommand,
  SetPilotBondmateCommand,
  SetPilotGearDamageTypeCommand,
  SetPilotHpCommand,
  SetLevelCommand,
  SetMechSkillCommand,
  SetSkillTriggerCommand,
  SetTalentRankCommand,
  SetLicenseRankCommand,
  SetCoreBonusCommand,
  AddPilotGearCommand,
  RemovePilotGearCommand,
  CreateMechCommand,
  DeleteMechCommand,
  RenameMechCommand,
  SetMechImageCommand,
  SetMechNotesCommand,
  SetMechPrototypeCommand,
  SetActiveMechCommand,
  SelectFrameCommand,
  EquipWeaponCommand,
  UnequipWeaponCommand,
  EquipSystemCommand,
  UnequipSystemCommand,
  AttachModCommand,
  DetachModCommand,
  RetrofitMountCommand,
  SpendRepairsCommand,
  FullRepairCommand,
  FullRepairSquadCommand,
  RestCommand,
  ApplyPrintedMechStateCommand,
  RestoreDestroyedMechContribution,
  RestoreDestroyedMechCommand,
  ReprintCommand,
  RestorePilotCommand,
  RestoreMechCommand,
  RestoreLoadoutCommand,
  RestorePrintedMechStateCommand,
  RecordEncounterCommitCommand,
  ApplyNpcWearCommand,
  ClearNpcWearCommand,
  RosterBatchCommand,
  RosterCommand,
  RosterLeafCommand,
} from "./commands";

export {
  applyRoster,
  type RosterEvent,
  type RosterChangedEvent,
  type RosterLedgerChangedEvent,
  type RosterApplyResult,
} from "./reducer";

export {
  MOUNT_SLOT_SIZES,
  SLOT_FITTINGS,
  slotSizesForMount,
  weaponFitsSlot,
  modFitsWeapon,
} from "./mounts";

// The composed mount array — bonus mounts (Improved Armament, Integrated Weapon)
// as a pure computed composition over dedicated per-loadout storage, not a stored
// append.
export {
  composedMounts,
  composedMountProvenance,
  MOUNT_RETROFITTING_BONUS_ID,
  type BonusMountProvenance,
  type CoreBonusCompendium,
} from "./composedMounts";

// Pilot allocation budgets — the same `base + level` caps the reducer enforces,
// exported so the `/roster` UI mirrors them as affordances (no re-derived caps).
export {
  MAX_TRIGGER_RANK,
  TRIGGER_BONUS_PER_RANK,
  triggerBonus,
  HASE_BUDGET_BASE,
  SKILL_BUDGET_BASE,
  TALENT_BUDGET_BASE,
  LL0_MAX_RANK,
  rankSum,
  maxHeldRank,
  rankCeilingAtLevel,
  haseBudget,
  skillBudget,
  talentBudget,
  coreBonusBudget,
} from "./budgets";

// SP (system-points) budget — the single source the reducer wall (`equip_system`
// gate) and the `compute.ts` display both import, so they can't drift. Compendium-aware.
export { computeSpMax, computeSpUsed, type SpCompendium } from "./sp";

// Loadout invariants — the post-apply legality predicate the three equip reducers
// (`equip_weapon`/`equip_system`/`attach_mod`) call after building `nextMech`, and the
// single source a Phase-3 kit affordance reuses (no parallel helper). Three tenants:
// SP budget (folds in the former inline check), Unique (≤1 `tg_unique` per surface),
// AI (≤1 `tg_ai` system). The seam a future declarative loadout-constraint loader plugs into.
export {
  checkLoadoutInvariants,
  loadoutViolations,
  superheavyBraceState,
  flexSlot1Locked,
  TG_UNIQUE,
  TG_AI,
  TG_NO_CASCADE,
  WEAPON_SIZE_SUPERHEAVY,
  WEAPON_SIZE_AUXILIARY,
  superheavyBarsSkirmish,
  type LoadoutViolation,
  type LoadoutInvariantCompendium,
  type SuperheavyBraceState,
} from "./loadoutInvariants";

// Pilot personal-gear limits/gate — the single source the reducer wall (`add_pilot_gear`)
// and the Phase-2 kit affordance both import, so the per-category caps (2/1/3, read off
// rules.json) can't drift. Category is derived off the compendium item's `type`. No bonus
// flow — the armor bonuses target the deferred `pilot-combat-stats` pilot stat compute.
export {
  PILOT_GEAR_LIMITS,
  pilotGearCategory,
  pilotGearCounts,
  canAddPilotGear,
  withPilotGear,
  type PilotGearCategory,
  type PilotGearCompendium,
} from "./pilotGear";

// License-rank budget/gate — the single source the reducer wall (`set_license_rank`,
// and the Phase-2 equip gate) and the Phase-3 kit affordance both import, so the cap
// can't drift. Snapshot invariant (`Σ non-GMS ranks ≤ level`, `each ≤ 3`); GMS is the
// free, seeded license. `ranksByManufacturer` is the seam core-bonuses will consume.
export {
  MAX_LICENSE_RANK,
  GMS_LICENSE_ID,
  seededGmsLicense,
  licenseBudget,
  licenseRankOf,
  spentLicenseRanks,
  withLicenseRank,
  licenseRequirement,
  meetsLicenseRequirement,
  licenseManufacturers,
  ranksByManufacturer,
  meetsCoreBonusPrereq,
  withCoreBonus,
  GMS_SOURCE,
  type LicensedItem,
  type LicenseCompendium,
  type CoreBonusRef,
} from "./licenses";

// Talent-exclusive gear gate: a pilot may equip an item carrying a `talent_id`
// only at ≥ its `talent_rank` in that talent. GMS license-level-0 items (all 10
// talent-gear items) pass the license gate, so this is the gap-closing gate. The
// single source the reducer wall and the kit affordance both import.
export {
  talentRequirement,
  meetsTalentRequirement,
  type TalentGatedItem,
} from "./talentGear";

// Talent-**integrated** gear — the auto-grant half: an `integrated` item on a
// talent rank auto-arms at spawn (never manually equipped), exclusive-replace
// across ranks. See
// `talentIntegratedGear.ts`'s module doc for the full model.
export {
  talentIntegratedGrants,
  isIntegratedTalentItem,
  type TalentIntegratedGrant,
  type TalentIntegratedCompendium,
  type RawTalent,
  type RawTalentRank,
} from "./talentIntegratedGear";

// Frame-**integrated** gear — the frame-side sibling of the above: equipment a
// frame hard-mounts (the Sherman's ZF4 SOLIDCORE), auto-armed at spawn from
// `frame.integrated[]`/`frame.core_system.integrated[]` and never manually
// equippable. See `frameIntegratedGear.ts`'s module doc.
export {
  integratingFrame,
  isFrameIntegratedItem,
  type FrameIntegratedCompendium,
  type RawIntegratingFrame,
} from "./frameIntegratedGear";

// The generic per-actor undo/redo authority — the keystone every domain history
// binds or extends. Lives here (not `shared/`) because the four histories do; it
// needs only `ApplyResult` + `CommandError` from `@lancer-vtt/shared`, so no cycle.
export {
  History,
  type BoundReducer,
  type UndoState,
  type ActorStacks,
} from "./commandHistory";

export {
  RosterHistory,
  scopeOfRosterCommand,
  mechScope,
  pilotScope,
  encounterCommitScope,
  npcWearScope,
  squadRepairScope,
  type RosterUndoState,
  type RosterActorStacks,
} from "./history";

// ── Encounter domain (the manual combat tracker) ────────────────────────────────

export type {
  Cell,
  HexCell,
  SquareCell,
  CombatantId,
  CombatantKind,
  CombatantBase,
  CombatantCurrent,
  Combatant,
  DeployedFrom,
  Affordance,
  AffordanceCap,
  AffordanceLimited,
  AffordanceSource,
  AffordanceStateEntry,
  DestructionOutcome,
  FrozenPilotBlock,
  FrozenMount,
  FrozenSystem,
  FrozenStructureTable,
  ObjectProfile,
  MineProfile,
  AuraProfile,
  AuraFacet,
  DamageType,
  WeaponProfile,
  WeaponDamage,
  FrozenNpcFeature,
  RangeKind,
  WeaponRange,
  StatusExpiry,
  StatusExpiryWho,
  EventEnd,
  StatusInstance,
  RulingSpec,
  EncounterState,
  EarmarkVerb,
  AttackVerb,
  GridExtent,
  TurnBudget,
  ResourceCapCadence,
  Turn,
  FlightHeading,
  AttackLock,
  HeldAction,
  Side,
  ActivationState,
  MoveReactionDecline,
  SplitMove,
  RoomId,
  RoomRect,
  Room,
  RoomEdge,
  AnnotationId,
  Annotation,
  AnnotationColor,
  AreaEffectId,
  AreaEffect,
  AreaGrant,
  DisclosureLevel,
  EncounterEnvironment,
  EncounterGround,
  SitrepZoneKind,
  SitrepZone,
  SitrepConfig,
  SitrepProgress,
  WeaponMode,
} from "./encounter/types";
export {
  affordanceKey,
  findAffordance,
  grantedAffordance,
  effectAffordance,
  grantedAffordanceKeys,
  SITREP_ZONE_KINDS,
  statusNames,
  hasStatus,
  isOpenDoor,
  isStunned,
  isSlowed,
  HIDDEN_STATUS,
  SHUT_DOWN_STATUS,
  BIOLOGICAL_STATUS,
  JAMMED_STATUS,
  SLOWED_STATUS,
  PRONE_STATUS,
  GRAPPLED_STATUS,
  IMMOBILIZED_STATUS,
  INVISIBLE_STATUS,
  PROWLING_STATUS,
  IGNORE_DIFFICULT_TERRAIN_STATUS,
  BLINDED_STATUS,
  SOFT_COVER_STATUS,
  GROUNDED_STATUS,
  MESMERIZED_STATUS,
  TETHERED_STATUS,
  TETHER_RANGE,
  TOWING_STATUS,
  REELING_STATUS,
  DOWN_AND_OUT_STATUS,
  DEAD_STATUS,
  CASCADING_STATUS,
  COMPCON_ENGAGED_STATUS,
  UNPILOTED_STATUS,
  JOCKEYING_STATUS,
  JOCKEYED_STATUS,
  RIDING_STATUS,
  RIDDEN_STATUS,
  RODEO_STATUS,
  BRACED_STATUS,
  onBracedTurn,
  bracedTurnLimit,
  type BracedTurnLimit,
  RODEO_RIDER_STATUS,
  encounterRooms,
  rectContainsCell,
  roomContainsCell,
  roomFloorCells,
  roomVolume,
  roomBoundaryEdges,
  subtractRoomCells,
  ROOM_CELL_VOLUME_M3,
  encounterAnnotations,
  ANNOTATION_COLORS,
  DEFAULT_ANNOTATION_COLOR,
  MAX_ANNOTATION_POINTS,
  selectWeaponProfile,
  weaponInstanceKey,
  describeWeaponInstance,
  formatWeaponCandidate,
  loadedResourceKey,
  thrownWeaponObjectId,
  isWeaponLoaded,
  ACTIONS_PER_TURN,
  REACTION_SLOT_ALLOWANCE,
  OVERCHARGE_COUNT_RESOURCE,
  ATTACK_ORDINAL_RESOURCE,
  attacksDeclaredThisTurn,
  TRAMPLE_SWEEP_RESOURCE,
  hasSweptTrampleThisTurn,
  WEAPON_MODE_LATCH_PREFIX,
  weaponModeLatchKey,
  encodeWeaponModeLatch,
  latchedWeaponMode,
  RESOURCE_CAP_PREFIX,
  resourceCapKey,
  resourceCapAvailable,
  resourceCapRawKey,
  ownTurnCapPrefix,
  sceneCapPrefix,
  turnCapPrefix,
  GRANTED_ACTION_ALLOWANCE_PREFIX,
  grantedActionAllowanceKey,
  grantedActionAllowanceBonus,
  EARMARK_VERBS,
  isEarmarkVerb,
  ATTACK_VERBS,
  isAttackVerb,
  FREE_ACTION_USE_PREFIX,
  freeActionUseKey,
  freeActionUses,
  GRANT_FREE_QUICK_ACTION_SENTINEL,
  OVERSHIELD_RESOURCE,
  sideOf,
  controlsCombatant,
  controlsActivation,
  controllersOf,
  hasFullView,
  isActor,
  isCharacter,
  isObject,
  hasHeatTrack,
  hasStructureTrack,
  hasStressTrack,
  goesDownAndOut,
  contributesToTerrain,
  saveBonusFor,
  objectGroupMembers,
  isMapAsset,
  isRooted,
  rootedVetoWarning,
  unactedOnSide,
  activeActor,
  activeAttack,
  heldAction,
  heldLockoutReason,
  freshActivation,
  encounterGridMode,
  gridExtent,
  MIN_GRID_DIM,
  MAX_GRID_DIM,
  ENCOUNTER_ENVIRONMENTS,
  isEncounterEnvironment,
  encounterEnvironment,
  ENCOUNTER_GROUNDS,
  DEFAULT_ENCOUNTER_GROUND,
  isEncounterGround,
  encounterGround,
  SITREP_TYPES,
  isSitrepType,
  hexCell,
  squareCell,
  gridFamily,
  tagCell,
  asHex,
  cellGridMismatch,
  canUseAction,
  quickTechOptionKey,
  canUseProtocolAction,
  spentActions,
  spentMove,
  recordSpend,
  turnBudgetVirgin,
  reactionSlotOpen,
  canUseReaction,
  canUseRoundAction,
  canUseSceneAction,
  canUseLimitedWeapon,
  limitedUsedCounts,
  limitedSystemUsedCounts,
  heldLimitedPool,
  destroyedItemResourceKey,
  isItemDestroyed,
  destroyedItemKeys,
  isDisclosureLevel,
  DISCLOSURE_RANK,
  disclosureOf,
  withDisclosureLevel,
  withRevealedFeatures,
  encounterShowEnemyHp,
  isCombatOver,
} from "./encounter/types";

// RAW activation selectors — the single source the reducer, room, CLI,
// and the two-column UI all read; the UI binds rows to `perUnitState` and never re-derives.
export {
  isAble,
  ableUnactedOnSide,
  openingSide,
  lastActedSide,
  roundComplete,
  perUnitState,
  previewActivation,
  planningTurnState,
  type UnitActivationState,
  pcCountFor,
  maxActivations,
  activationCountsOnSide,
  type ActivationCounts,
} from "./encounter/activation";

export {
  CURRENT_ENCOUNTER_SCHEMA_VERSION,
  DEFAULT_MAP_RADIUS,
  MIN_LOADABLE_ENCOUNTER_SCHEMA_VERSION,
  emptyEncounter,
  loadEncounter,
} from "./encounter/migrate";

export type { TerrainProperties, TerrainCell, TerrainMap, EdgeTerrain, EdgeMap } from "./encounter/terrain";
export {
  emptyTerrain,
  cellProperties,
  propertiesAtKey,
  terrainPropertyEntries,
  terrainCellAt,
  customTerrainCell,
  normalizeTerrainProperties,
  terrainPropertiesKey,
  normalizeTerrainCell,
  terrainMapProblem,
  blocksMovement as terrainBlocksMovement,
  blocksSight as terrainBlocksSight,
  moveCost as terrainMoveCost,
  solidTerrainKeys,
  setCellTerrain,
  terrainSight,
  cellCover,
  cellDangerous,
  cellHazard,
  DEFAULT_HAZARD_TYPE,
  emptyEdges,
  edgeMapKey,
  edgeTerrain,
  edgeBlocksMovement,
  edgeBlocksSight,
  setEdgeTerrain,
  terrainVisibility,
} from "./encounter/terrain";

// The terrain tile catalogue (`decisions/0185`): a cell stores a tile id and the engine
// resolves its mechanics through the catalogue.
export type { TileType, TileTypeId } from "./encounter/tiles";
export {
  TERRAIN_TILES,
  TILE_TYPE_IDS,
  CUSTOM_TILE,
  OPEN_GROUND_TILE,
  isTileTypeId,
  tileType,
  tileProperties,
  terrainCellProblem,
} from "./encounter/tiles";

// Terrain mechanics regions: the painted terrain grouped into pieces that share mechanics, and
// the chip words that name a property bag.
export type { TileProperty, TilePropertyId, TerrainRegion, TerrainRegionBasis } from "./encounter/terrainRegions";
export { tilePropertyList, terrainRegionLabel, terrainMechanicsRegions } from "./encounter/terrainRegions";

// The map-asset catalogue (`decisions/0193`): set pieces spawned as object combatants, with
// their mechanics snapshotted at spawn.
export type { MapAsset, MapAssetId } from "./encounter/mapAssets";
export { MAP_ASSETS, MAP_ASSET_IDS, drawnAssetId, isMapAssetId, mapAsset } from "./encounter/mapAssets";

// Procedural terrain generation (`mapgen.ts`) — the third terrain-authoring mode
// alongside per-cell painting (`set_terrain`) and preset loads. A pure, seeded
// function producing a `TerrainMap` that ships through the SAME `apply_terrain_map`
// command a preset load uses; no new state, command, or persistence.
export type {
  MapgenOptions,
  MapgenClass,
  MapgenRegion,
  MapgenRegionStats,
  MapgenResult,
  MapgenStats,
  Field,
  FbmArgs,
  NoiseFieldArgs,
} from "./encounter/mapgen";
export {
  DEFAULT_MAPGEN,
  generateTerrain,
  MAPGEN_DEFAULT_TILES,
  mapgenTileProblem,
  renderTerrainAscii,
  // The noise primitives are exported for testing and for any future generator that
  // wants to reuse the field machinery (e.g. a hex-grid variant).
  noiseField,
  rankNormalize,
  quantileThreshold,
  quantileThresholdAt,
  perlin2,
  fbm,
  hashSeed,
} from "./encounter/mapgen";

// The object-contributions seam: derives
// the same blocksSight/soft/hard-cover cell sets terrain.ts produces, but from placed,
// non-Destroyed object/deployable combatants' footprints × `objectProfile` — folded into
// `terrainVisibility` above via its optional `combatants` arg.
export type { CellSight, SightlinesFromArgs } from "./encounter/sightlines";
export { sightlinesFrom } from "./encounter/sightlines";
export type { ObjectContributions } from "./encounter/objectContributions";
export { objectContributions, emptyObjectContributions } from "./encounter/objectContributions";

// The area-contributions seam: the structural
// sibling of ObjectContributions above, deriving softCoverCells from live `AreaEffect`
// records (via `space.disk`) instead of terrain flags or placed combatants — folded into
// `terrainVisibility` above via its optional `areaEffects` arg. No `excludeCoverFrom`
// equivalent: an area has no combatant identity to exclude.
export type { AreaContributions } from "./encounter/areaContributions";
export { areaContributions, areaHolds, emptyAreaContributions, noReactionsAreaHolding, outsideAttackDifficultyAreas } from "./encounter/areaContributions";

// The movement-side twin: the same
// placed/live/non-Destroyed object derivation, but producing a per-cell `moveCost`
// map for `movement.ts`'s `movementContext` instead of sight/cover sets.
export { objectMoveCostCells } from "./encounter/objectMovementContributions";

// Object groups: the
// group-delete command builder over `objectGroupMembers` (exported above with the rest
// of the Combatant selectors).
export { removeObjectGroupCommand } from "./encounter/objectGroups";

export type {
  AddCombatantCommand,
  EndCombatCommand,
  ReopenCombatCommand,
  SetTerrainCommand,
  SetEdgeCommand,
  ApplyTerrainMapCommand,
  SetRoomCommand,
  RemoveRoomCommand,
  AddAnnotationCommand,
  RemoveAnnotationCommand,
  SetAnnotationCommand,
  RemoveCombatantCommand,
  SetHpCommand,
  SetHeatCommand,
  SetStructureCommand,
  SetStressCommand,
  SetBurnCommand,
  SetAffordanceStateCommand,
  SetWeaponLoadedCommand,
  ApplyStatusCommand,
  GrantActionAllowanceCommand,
  GrantMoveCommand,
  GrantRulingCommand,
  RestoreStatusesCommand,
  RemoveStatusCommand,
  SetCombatantNameCommand,
  SetControllerCommand,
  SetConcealedCommand,
  SetDisclosureCommand,
  SetTokenImageCommand,
  SetHpDisclosureCommand,
  ResizeGridCommand,
  SetEnvironmentCommand,
  SetGroundCommand,
  SetSitrepCommand,
  EditCombatantBaseCommand,
  MoveTokenCommand,
  WalkTokenCommand,
  PlaceTokenCommand,
  TeleportTokenCommand,
  StandUpCommand,
  RestoreStandCommand,
  OrderCombatantsCommand,
  EndRoundCommand,
  ActivateUnitCommand,
  EndTurnCommand,
  StampActivatedCommand,
  UnstampActivatedCommand,
  RestoreCombatantCommand,
  RestoreCombatantBaseCommand,
  RestorePosCommand,
  SetActivationCommand,
  SpendActionCommand,
  SpendReactionCommand,
  RecordMoveReactionDeclineCommand,
  SetSplitMoveCommand,
  RestoreBudgetCommand,
  SetDoorStateCommand,
  RestoreDoorStateCommand,
  BoostCommand,
  GrantOverchargeCommand,
  OpenAttackCommand,
  CloseAttackCommand,
  ConvertBarrageToSkirmishCommand,
  PrepareCommand,
  DropPrepareCommand,
  SpendActionUseCommand,
  ApplyResolvedCommand,
  EncounterBatchCommand,
  EncounterCommand,
  EncounterLeafCommand,
} from "./encounter/commands";

export type {
  ToHitStep,
  DamageStep,
  HpDeltaStep,
  HeatDeltaStep,
  BurnSetStep,
  StatusAddStep,
  StatusRemoveStep,
  StatusSuspendSetStep,
  ResourceSetStep,
  AffordanceUseSetStep,
  ResourceClearStep,
  ResourceDeltaStep,
  SaveStep,
  SaveContribution,
  MoveStep,
  MoveBudgetDeltaStep,
  ForcedMoveStep,
  ForcedMoveCollision,
  StructureDeltaStep,
  StressDeltaStep,
  InterceptStep,
  TableCheckStep,
  AiCascadeCheckStep,
  LinkStep,
  DestroyStep,
  DestroyItemStep,
  ContestStep,
  DischargeSetStep,
  MissChanceStep,
  CostWaivedStep,
  MineArmedSetStep,
  ConcealedSetStep,
  DisclosureSetStep,
  FeaturesRevealedStep,
  SpawnObjectStep,
  DespawnObjectStep,
  AreaAddStep,
  AreaRemoveStep,
  ResolvedStep,
  ResolutionAbout,
} from "./encounter/steps";
export { GRAPPLE_DOMINANCE_STATUS, GRAPPLE_SIZE_EDGE_STATUS, GRAPPLE_SIZE_PARITY_STATUS, grappleDominantOf, grapplePartner, grappleSizeOrder, grappledStatus } from "./encounter/grappleDominance";
export { GM_ACTOR, invertStep, invertSteps, statusFacetsFromInstance, UNDISCLOSED_FEATURE_NAME, UNDISCLOSED_WEAPON_NAME } from "./encounter/steps";
export type { AttackFamily, AttackFx, AttackFxArea, AttackPalette, SaveFx } from "./encounter/attackFx";
export { ATTACK_FAMILIES } from "./encounter/attackFx";
export { KRAUL_IMPALED_STATUS, KRAUL_LINE_STATUS, kraulLineSnapSteps } from "./encounter/kraulLine";

// The class-tier loadout redaction over a recorded resolution's SOURCES — the walk
// `EncounterRoom.broadcastResolution` runs once, viewer-agnostically, beside its `about.weapon`
// strip. Paired with `projectCombatantFor`'s class-tier branch (see both doc comments).
export { undisclosedSourceNames, redactUndisclosedSteps, redactTechOption, redactAboutItem, type UndisclosedSourceNames } from "./encounter/resolutionRedaction";
export { featureIdNamed, featuresRevealedBy, isRevealedFeature, reactionSpendsIn, withFeatureReveals, type ReactionSpend } from "./encounter/featureReveal";
export {
  FORECAST_UNKNOWN,
  type AttackForecast,
  type AttackForecastContribution,
  type AttackForecastCost,
  type AttackForecastDamage,
  type AttackForecastDamageType,
  type AttackForecastIllegal,
  type AttackForecastResult,
  type ForecastUnknown,
  type MaskedAttackForecast,
} from "./encounter/attackForecast";
export { maskAttackForecast, type MaskAttackForecastArgs } from "./encounter/attackForecastMask";

export { applyResolved, applyResolvedStep } from "./encounter/applyResolved";

export {
  applyEncounter,
  type EncounterEvent,
  type EncounterChangedEvent,
  type EncounterApplyResult,
} from "./encounter/reducer";

// The per-encounter spatial PORT factory — the engine binds the returned
// `World<Cell>` and stays grid-agnostic. Re-export `World` for consumers.
export type { World } from "@lancer-vtt/space";
export { worldFor, hexWorldFor, squareWorldFor, parseCell } from "./encounter/world";

// Movement-legality seam (shared by the `move_token` reducer wall and the VTT
// movement-range overlay): the composed `blocked`/`inBounds`/`moveCost`/`blocksEdge`
// context, and `reachableForCombatant` — the read side that paints "where can this
// selected unit go?" from the exact rule the server enforces.
export { movementContext, newEngagersOnStep, placements, reachableForCombatant, reachableCells, movePathCells, movePathAnchors, movePathThrough, trampleTrailTo, checkMovePath, charactersCrossed, defaultRouteContext, trampleRouteRefusal, moveBudgetFor, mayPlayMove, voluntaryMoveBar, teleportTargets, teleportLandings, grantedMoveLandings, tetherBreaker, towedPartnerOf, flightHeadingAllows, classifyOccupant, DISENGAGED_STATUS, FEINTING_STATUS, feintedBy, TRIPPING_STATUS, FLYING_STATUS, TERRAFORMING_STATUS, TRAMPLING_STATUS } from "./encounter/movement";
// Auto-Boost on a PLAY move (`move-auto-boost`): whether a destination needs a folded Boost, or why the Boost is refused.
export { moveBoostFold, moveBoostRefusal, movePathPreview, moveReaches, type MoveBoostFold, type MovePathPreview } from "./encounter/moveBoost";
export { BOOST_BLOCKER_KINDS, boostBlocker, type BoostBlocker } from "./encounter/handlers/budget";
export { NEAREST_PLACEMENT_DEFAULT_WITHIN, nearestPlacement, type NearestPlacement, type NearestPlacementArgs } from "./encounter/nearestPlacement";
export { endpointFitterIn, placementFailure, placementFitter, placementFits, swapFits, type PlacementFailure, type PlacementFitArgs, type PlacementMover } from "./encounter/placementFit";
export {
  squareAnchor,
  cellAsSquare,
  primaryReach,
  threatValue,
  isAreaRange,
  isRangedAttack,
  isRangedAttackAt,
  attackReachCells,
  attackAffectedCells,
  attackAffectedCombatants,
  combatantInReach,
  attackReachKeys,
  attackReachCellList,
  type ReachCell,
  attackAffectedKeys,
  attackAffectedCombatantKeys,
  combatantFootprintKeys,
  combatantInReachKeys,
} from "./encounter/attackRange";

export {
  EncounterHistory,
  type EncounterUndoState,
  type EncounterActorStacks,
  type ForwardLogEntry,
  annotationScope,
  scopeOfEncounterCommand,
  issuerOfEncounterCommand,
} from "./encounter/history";

// Fog-of-war (GM concealment) — the broadcast-time pure view seam. `visibleTo` is the
// single predicate a later follow-on (computed-LoS FoW) plugs
// into; `projectEncounterFor` is what the per-socket wire wiring calls.
// `omissionTriggered` is the audience-less core underneath `visibleTo` — exported because
// `backend/src/encounterRoom.ts`'s `feedOmitted` consumes it directly for the surfaces that
// have no per-socket audience.
export {
  omissionTriggered,
  visibleTo,
  projectEncounterFor,
  projectCombatantFor,
  projectForDisplay,
  type VisibleToArgs,
  type ProjectCombatantArgs,
  type ProjectedEncounterState,
  type ProjectedCombatant,
  type DisplayCombatant,
  type PreRollChoicePrompt,
  type OptInRiderPrompt,
  type OptInActionRiderPrompt,
  type MaskedCombatant,
  type ClassMaskedCombatant,
  type LoadoutMaskedCombatant,
  type HpHiddenCombatant,
  type ClassTierBase,
  type LoadoutTierBase,
} from "./encounter/projection";

// ── Game domain (durable multiplayer game / one server = one game) ───────────────

export type {
  SlotRole,
  SlotId,
  SlotViewState,
  SlotBanner,
  Slot,
  SavedRuling,
  SavedRulingId,
  GameState,
} from "./game/types";
export { emptyViewState } from "./game/types";

// ── The campaign codex ─────────────────────────────────────────────────────────
//
// Read-only world content (`<world>/codex.json`) plus its loader gate — a plain,
// one-audience document with no reveal state anywhere in the stack.

export type {
  CodexEntryId,
  CodexFactId,
  CodexKind,
  CodexFact,
  ChartNode,
  ChartNodeClass,
  ChartTransit,
  CodexEntry,
  CodexContent,
} from "./codex/types";
export { CODEX_KINDS, emptyCodex, codexIndex } from "./codex/types";
export { validateCodexContent, parseCodexFile } from "./codex/validate";
export { backdropReadout, isBackdropEntry, type BackdropReadout } from "./codex/backdrop";

export {
  CURRENT_GAME_SCHEMA_VERSION,
  DEFAULT_GAME_ID,
  emptyGame,
  migrate as migrateGame,
} from "./game/migrate";
export type { TableScene } from "./game/tableScene";
export {
  NARRATIVE_SCENE,
  encounterScene,
  tableSceneEncounterId,
  parseTableScene,
  describeTableScene,
} from "./game/tableScene";

export type {
  DefineSlotCommand,
  SetSlotRoleCommand,
  RemoveSlotCommand,
  SetRoomPasswordCommand,
  SetSlotViewCommand,
  SetTableSceneCommand,
  SetBackdropCommand,
  SaveRulingCommand,
  DeleteSavedRulingCommand,
  RestoreSavedRulingsCommand,
  DeleteRoomCommand,
  CapturedRoom,
  ResetWorldCommand,
  CapturedWorld,
  RestoreSlotCommand,
  RestoreRoomCommand,
  RestoreWorldCommand,
  GameBatchCommand,
  GameCommand,
  GameLeafCommand,
} from "./game/commands";

export {
  applyGame,
  type GameEvent,
  type RoomDeletedEvent,
  type RoomRestoredEvent,
  type WorldResetEvent,
  type WorldRestoredEvent,
  type SlotRemovedEvent,
  type SlotRestoredEvent,
  type GameApplyResult,
} from "./game/reducer";

export {
  captureControlAssignments,
  sweptControlAssignments,
  assignmentsByEncounter,
  type CapturedControlAssignment,
} from "./game/controlAssignments";

export {
  GameHistory,
  type GameUndoState,
  type GameActorStacks,
} from "./game/history";

export { GameRegistry } from "./game/registry";

// The wire-boundary allowlist projection — the only shape of `GameState` that may
// cross a websocket to a client.
export { projectGame, type PublicGameState } from "./game/project";

// ── Permission gate (ownership-only, server-authoritative) ──────────────────────

export {
  canIssueRoster,
  canIssueEncounter,
  canResolveIntent,
  ownsPilot,
  type ActorRole,
} from "./permissions";

// What a finished fight still accepts (`end_combat`).
export { COMBAT_PLAY_COMMANDS, COMBAT_OVER_REASON, checkCombatLive } from "./encounter/combatOver";

// Inverse-only command tiers — refused at wire intake, never logged on a forward apply.
export {
  isInverseOnlyEncounterCommand,
  isInverseOnlyRosterCommand,
  isInverseOnlyGameCommand,
  hasInverseOnlyEncounterCommand,
  hasInverseOnlyRosterCommand,
  hasInverseOnlyGameCommand,
} from "./inverseOnly";
