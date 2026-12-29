/**
 * Encounter command construction — the pure heart of the `lvtt encounter` CLI.
 *
 * Like `commands.ts` (the presence domain) and `roster-commands.ts` (the roster
 * domain), this turns parsed args into the exact same `EncounterCommand` the
 * webapp would build and hands it to the driver. Nothing here talks to a socket
 * or mutates state — `encounter-session.ts` submits these over the ws to the
 * server-authoritative room.
 *
 * Every command shape is imported from `@lancer-vtt/domain` (never an inline
 * JSON shape) so the CLI can't drift from the reducer's vocabulary. The
 * `actorId` is filled at submit time from the room's `encounter_welcome.you.id`
 * — unlike the roster CLI's fixed `cli` actor, the encounter CLI's actor is the
 * server-assigned connection identity (its per-actor undo keys off it).
 *
 * NB the `add` verb is special: it does NOT build its command here, because
 * constructing an `add_combatant` requires running a *spawn adapter*
 * (`@lancer-vtt/rules`'s `spawnMech`/`spawnNpc` over a roster pilot + compendium)
 * to freeze the combatant's base block *before* the command is issued (the
 * frozen-base discipline — the reducer reads no compendium). That spawn step is
 * I/O-shaped (it loads a roster file + the compendium), so it lives in the
 * `encounter-cli.ts` handler, not in this pure module.
 */
import type {
  ActivateUnitCommand,
  AddAnnotationCommand,
  RemoveRoomCommand,
  Room,
  RoomId,
  SetRoomCommand,
  Annotation,
  AnnotationId,
  BoostCommand,
  SpendActionUseCommand,
  EndTurnCommand,
  ApplyResolvedCommand,
  ApplyStatusCommand,
  GrantActionAllowanceCommand,
  GrantMoveCommand,
  GrantRulingCommand,
  RulingSpec,
  ApplyTerrainMapCommand,
  Cell,
  TerrainCell,
  TerrainMap,
  EdgeMap,
  Combatant,
  CombatantBase,
  CombatantId,
  AddCombatantCommand,
  DisclosureLevel,
  EdgeTerrain,
  EditCombatantBaseCommand,
  EncounterEnvironment,
  EncounterGround,
  EndCombatCommand,
  ReopenCombatCommand,
  EndRoundCommand,
  MoveTokenCommand,
  PlaceTokenCommand,
  TeleportTokenCommand,
  RemoveAnnotationCommand,
  SetAnnotationCommand,
  StandUpCommand,
  OrderCombatantsCommand,
  RemoveCombatantCommand,
  RemoveStatusCommand,
  ResizeGridCommand,
  SetCombatantNameCommand,
  SetControllerCommand,
  SetDisclosureCommand,
  SetTokenImageCommand,
  SetHpDisclosureCommand,
  SetEdgeCommand,
  SetEnvironmentCommand,
  SetGroundCommand,
  SetHeatCommand,
  SetStructureCommand,
  SetStressCommand,
  SetBurnCommand,
  SetAffordanceStateCommand,
  SetWeaponLoadedCommand,
  AffordanceStateEntry,
  SetHpCommand,
  SetSitrepCommand,
  SetTerrainCommand,
  SetActivationCommand,
  SetDoorStateCommand,
  PrepareCommand,
  DropPrepareCommand,
  HeldAction,
  ActivationState,
  Side,
  SitrepConfig,
  StatusExpiry,
} from "@lancer-vtt/domain";
import type { AttackTarget, EndAttack, StopBarrageAsSkirmish, MineDamageType, RequestActivate, RequestAttack, RequestBarrage, RequestBootUp, RequestDeployDrone, RequestDeployMine, RequestDetectMine, RequestDetonateMine, RequestDisarmMine, RequestDismount, RequestDisengage, RequestEject, RequestEngageCompCon, RequestTakeBackCompCon, RequestFullTech, RequestGrappleBreak, RequestGrappleContest, RequestGrappleRelease, RequestHide, RequestJockey, RequestGmDamage, GmDamageType, RequestJockeyMenu, RequestMount, RequestMove, RequestOvercharge, RequestReload, RequestRide, RequestRideDismount, RequestSearch, RequestSelfDestruct, RequestShakeOff, RequestShutDown, RequestStabilize, StabilizePrimary, StabilizeSecondary, WireCell } from "@lancer-vtt/shared";

/** Splice a pre-built (already-frozen) combatant into the encounter + turn order. */
export function addCombatant(actorId: string, combatant: Combatant): AddCombatantCommand {
  return { type: "add_combatant", actorId, combatant };
}

export function removeCombatant(actorId: string, combatantId: CombatantId): RemoveCombatantCommand {
  return { type: "remove_combatant", actorId, combatantId };
}

export function setHp(actorId: string, combatantId: CombatantId, hp: number): SetHpCommand {
  return { type: "set_hp", actorId, combatantId, hp };
}

export function setHeat(actorId: string, combatantId: CombatantId, heat: number): SetHeatCommand {
  return { type: "set_heat", actorId, combatantId, heat };
}

export function setStructure(actorId: string, combatantId: CombatantId, structure: number): SetStructureCommand {
  return { type: "set_structure", actorId, combatantId, structure };
}

export function setStress(actorId: string, combatantId: CombatantId, stress: number): SetStressCommand {
  return { type: "set_stress", actorId, combatantId, stress };
}

export function setBurn(actorId: string, combatantId: CombatantId, burn: number): SetBurnCommand {
  return { type: "set_burn", actorId, combatantId, burn };
}

export function setWeaponLoaded(actorId: string, combatantId: CombatantId, args: { weapon: string; loaded: boolean }): SetWeaponLoadedCommand {
  return { type: "set_weapon_loaded", actorId, combatantId, weapon: args.weapon, loaded: args.loaded };
}

export function setAffordanceState(
  actorId: string,
  combatantId: CombatantId,
  ledger: { key: string; entry?: AffordanceStateEntry },
): SetAffordanceStateCommand {
  return { type: "set_affordance_state", actorId, combatantId, key: ledger.key, ...(ledger.entry !== undefined ? { entry: ledger.entry } : {}) };
}

export type ApplyStatusArgs = {
  actorId: string;
  combatantId: CombatantId;
  status: string;
  expiry?: StatusExpiry;
  /** The paired combatant — the Bondmate/Type-3 relationship pointer. */
  partner?: CombatantId;
  /** The applying combatant — a manual-tier `StatusInstance.source`, e.g. an Exemplar's Mark. */
  source?: CombatantId;
};

export function applyStatus(args: ApplyStatusArgs): ApplyStatusCommand {
  const { actorId, combatantId, status, expiry, partner, source } = args;
  return {
    type: "apply_status",
    actorId,
    combatantId,
    status,
    ...(expiry ? { expiry } : {}),
    ...(partner ? { partner } : {}),
    ...(source ? { source } : {}),
  };
}

export type GrantRulingArgs = {
  actorId: string;
  combatantId: CombatantId;
  status: string;
  ruling: RulingSpec;
  expiry?: StatusExpiry;
  /** Stack onto a same-named ruling instead of replacing it (`GrantRulingCommand.stack`). */
  stack?: boolean;
};

/**
 * Mint an ad-hoc GM ruling — a mechanically real boon/bane carried by a
 * status instance, with the GM's stated reason. GM-only at the permission gate, and gated again
 * at the referee tier against reserved status names.
 */
export function grantRuling(args: GrantRulingArgs): GrantRulingCommand {
  const { actorId, combatantId, status, ruling, expiry, stack } = args;
  return {
    type: "grant_ruling",
    actorId,
    combatantId,
    status,
    ruling,
    ...(expiry ? { expiry } : {}),
    ...(stack === true ? { stack: true } : {}),
  };
}

/**
 * Grant one extra Quick action to the ACTING unit. The referee
 * refuses this unless `combatantId` IS the acting unit — the reducer writes the acting unit's
 * budget and ignores the named combatant, so an ungated grant would help the wrong one.
 */
export function grantActionAllowance(actorId: string, combatantId: CombatantId): GrantActionAllowanceCommand {
  return { type: "grant_action_allowance", actorId, combatantId };
}

/** Grant the acting unit extra movement — Boost's arithmetic, none of its costs. */
export function grantMove(actorId: string, combatantId: CombatantId, cells: number): GrantMoveCommand {
  return { type: "grant_move", actorId, combatantId, cells };
}

export function removeStatus(actorId: string, combatantId: CombatantId, status: string): RemoveStatusCommand {
  return { type: "remove_status", actorId, combatantId, status };
}

export function setCombatantName(actorId: string, combatantId: CombatantId, name: string): SetCombatantNameCommand {
  return { type: "set_combatant_name", actorId, combatantId, name };
}

/**
 * Reassign a combatant's controller, and optionally its side — GM-only
 * manual-tier. `controllerSlotId` is mandatory (`null` hands the
 * combatant back to the GM); `allegiance` is optional — omitted leaves the current side
 * untouched. See {@link SetControllerCommand}'s own doc comment for the full rationale.
 */
export function setController(args: {
  actorId: string;
  combatantId: CombatantId;
  controllerSlotId: string | null;
  allegiance?: Side;
  /**
   * The complete new co-controller list (replace, not merge), or omitted to leave
   * the current co-drivers untouched. The CLI's
   * `--add-controller`/`--remove-controller` ergonomics resolve to a whole list here via a
   * read-modify-write against live state, so this stays the command's simple replace shape.
   */
  coControllerSlotIds?: string[];
  /**
   * The complete new VISIBILITY-grant list (replace, not merge), or omitted to leave the
   * current view grants untouched — `decisions/0179`. Deliberately a THIRD list rather
   * than a consequence of the co-list: visibility is not derived from control, so a slot
   * can hold CTRL without EYES (and vice versa). The CLI's `grant`/`revoke` verbs resolve
   * their `--control-only`/`--view-only` narrowing to whole lists here, same
   * read-modify-write shape as the co-list above.
   */
  visibilityGrantSlotIds?: string[];
}): SetControllerCommand {
  const { actorId, combatantId, controllerSlotId, allegiance, coControllerSlotIds, visibilityGrantSlotIds } = args;
  return {
    type: "set_controller",
    actorId,
    combatantId,
    controllerSlotId,
    ...(allegiance !== undefined ? { allegiance } : {}),
    ...(coControllerSlotIds !== undefined ? { coControllerSlotIds } : {}),
    ...(visibilityGrantSlotIds !== undefined ? { visibilityGrantSlotIds } : {}),
  };
}

/**
 * Set a combatant's manual GM disclosure level. GM-only at the server gate.
 * `level` is omitted only to build the
 * internal "clear to unset" inverse — the CLI verb always supplies one of the three levels.
 */
export function setDisclosure(actorId: string, combatantId: CombatantId, level?: DisclosureLevel): SetDisclosureCommand {
  return { type: "set_disclosure", actorId, combatantId, disclosure: level };
}

/**
 * Set (or, with `image` omitted, clear) a combatant's GM-set board token image. GM-only at the
 * server gate. See {@link SetTokenImageCommand}.
 */
export function setTokenImage(actorId: string, combatantId: CombatantId, image?: string): SetTokenImageCommand {
  return { type: "set_token_image", actorId, combatantId, ...(image ? { image } : {}) };
}

/**
 * Set the encounter's per-encounter live-HP policy — whether a fully-disclosed
 * hostile's current HP streams live
 * to players. GM-only at the server gate. Encounter-level, no `combatantId`.
 */
export function setHpDisclosure(actorId: string, showEnemyHp: boolean): SetHpDisclosureCommand {
  return { type: "set_hp_disclosure", actorId, showEnemyHp };
}

/**
 * Edit a combatant's frozen base mid-fight. Replaces the
 * whole base wholesale (the caller computes the new base, e.g. the current base with
 * a combat-only weapon spliced in). The GM-only "equip a weapon mid-fight" gesture.
 */
export function editCombatantBase(actorId: string, combatantId: CombatantId, base: CombatantBase): EditCombatantBaseCommand {
  return { type: "edit_combatant_base", actorId, combatantId, base };
}

/** Move (or first-place) a combatant's token to anchor cell `to`. */
export function moveToken(actorId: string, combatantId: CombatantId, to: Cell): MoveTokenCommand {
  return { type: "move_token", actorId, combatantId, to };
}

/**
 * Build the **move intent** (`RequestMove`)
 * the `move` verb sends — the PLAY-mode voluntary-movement counterpart to {@link moveToken},
 * riding the checkpoint pre-apply seam instead of a raw command. In production (empty checkpoint
 * registry) this still resolves immediately — a silent pass-through.
 * `choices` carries a pre-declared checkpoint-offer answer — the `--choice` scripted-
 * answer precedent every other CLI resolution verb already uses — so a re-submit of the echoed
 * intent (after a checkpoint halt) can record e.g. `{ "move_checkpoint:overwatch:bmech": "take" }`.
 * `autoBoost: false` refuses the room's Boost fold (`move --no-boost`); by default, when only a
 * Boost reaches `to`, the room Boosts first.
 * Imported from `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestMove(combatantId: CombatantId, to: Cell, opts: { choices?: Record<string, string>; autoBoost?: boolean; path?: Cell[] } = {}): RequestMove {
  const { choices, autoBoost, path } = opts;
  return {
    type: "request_move",
    combatantId,
    to: to as WireCell,
    ...(path !== undefined ? { path: path as WireCell[] } : {}),
    ...(choices && Object.keys(choices).length > 0 ? { choices } : {}),
    ...(autoBoost === false ? { autoBoost: false as const } : {}),
  };
}

/**
 * Authoring placement (edit mode): drop a token on any cell its
 * footprint fits, dropping the Speed/path budget `moveToken` enforces. GM-only at
 * the server gate — the edit-mode counterpart to `moveToken`.
 */
export function placeToken(actorId: string, combatantId: CombatantId, to: Cell): PlaceTokenCommand {
  return { type: "place_token", actorId, combatantId, to };
}

/**
 * Teleport (RAW Core p.63): an instant move to a free
 * cell within the combatant's frozen `base.teleport.range` — the third movement peer to
 * `moveToken`/`placeToken`. The reducer hard-enforces the acting-turn/status/capability/
 * range/endpoint/budget walls; see `TeleportTokenCommand`'s doc comment.
 */
export function teleportToken(actorId: string, combatantId: CombatantId, to: Cell): TeleportTokenCommand {
  return { type: "teleport_token", actorId, combatantId, to };
}

/**
 * Stand up from Prone (RAW Core p.77): a rules-following
 * command, hard-rejected (a logged no-op) unless the combatant is the acting unit, carries
 * Prone, is not Immobilized/Stunned/Shut Down/Down and Out, and has its standard move
 * unspent (the strict-stand fork). Removes Prone and zeroes the move
 * budget; costs no action, never touches `pos`.
 */
export function standUp(actorId: string, combatantId: CombatantId): StandUpCommand {
  return { type: "stand_up", actorId, combatantId };
}

/** Set (replace) a cell's terrain flags. Empty flags (`{}`) clears the cell. */
export function setTerrain(actorId: string, cell: Cell, terrain: TerrainCell): SetTerrainCommand {
  return { type: "set_terrain", actorId, cell, terrain };
}

/**
 * Toggle a door's open/shut state — manual-tier,
 * GM-only. `unit` is any member of the door's object group (or the door itself, if
 * ungrouped); the reducer resolves the whole group and flips every LIVE section.
 */
export function setDoorState(actorId: string, unit: CombatantId, open: boolean): SetDoorStateCommand {
  return { type: "set_door_state", actorId, unit, open };
}

/** Set (replace) the flags on the edge between adjacent cells `a` and `b`. Empty flags (`{}`) clears the wall. */
export type SetEdgeArgs = {
  actorId: string;
  a: Cell;
  b: Cell;
  edge: EdgeTerrain;
};

export function setEdge(args: SetEdgeArgs): SetEdgeCommand {
  const { actorId, a, b, edge } = args;
  return { type: "set_edge", actorId, a, b, edge };
}

/** Replace the whole map (terrain + edges + radius) in one undoable step — the preset-load command. */
export type ApplyTerrainMapArgs = {
  actorId: string;
  terrain: TerrainMap;
  edges: EdgeMap;
  mapRadius: number;
};

export function applyTerrainMap(args: ApplyTerrainMapArgs): ApplyTerrainMapCommand {
  const { actorId, terrain, edges, mapRadius } = args;
  return { type: "apply_terrain_map", actorId, terrain, edges, mapRadius };
}

/** Resize the 2d-square grid to `width` × `height` cells (the tool-panel's dimensions control). */
export function resizeGrid(actorId: string, width: number, height: number): ResizeGridCommand {
  return { type: "resize_grid", actorId, width, height };
}

/**
 * Set (or, with `null`, clear) the encounter's environment/hazard tag (the TERRAIN window's
 * Environment section; GM-only). Read by the effects DSL's
 * `scene_environment` predicate — see {@link SetEnvironmentCommand}'s own doc comment.
 */
export function setEnvironment(actorId: string, environment: EncounterEnvironment | null): SetEnvironmentCommand {
  return { type: "set_environment", actorId, environment };
}

/** Set (or, with `null`, clear back to forest floor) the encounter's map ground (GM-only). */
export function setGround(actorId: string, ground: EncounterGround | null): SetGroundCommand {
  return { type: "set_ground", actorId, ground };
}

/**
 * Author (or, with `null`, clear back to deathmatch) the encounter's sitrep
 * (`lvtt encounter sitrep set|clear`, GM-only).
 */
export function setSitrep(actorId: string, sitrep: SitrepConfig | null): SetSitrepCommand {
  return { type: "set_sitrep", actorId, sitrep };
}

// ── annotations (the first player-writable map primitive) ────

/** Create a new annotation (`add_annotation` — see the command's doc for why this is a distinct verb from `set_annotation`). */
export function addAnnotation(actorId: string, annotation: Annotation): AddAnnotationCommand {
  return { type: "add_annotation", actorId, annotation };
}

/** Store a room wholesale: create it, or replace the one with that id. */
export function setRoom(actorId: string, room: Room): SetRoomCommand {
  return { type: "set_room", actorId, room };
}

/** Remove a room by id. */
export function removeRoom(actorId: string, roomId: RoomId): RemoveRoomCommand {
  return { type: "remove_room", actorId, roomId };
}

/** Remove an annotation by id. */
export function removeAnnotation(actorId: string, annotationId: AnnotationId): RemoveAnnotationCommand {
  return { type: "remove_annotation", actorId, annotationId };
}

/** Replace an EXISTING annotation wholesale (recolor / points rewrite) — rejected if unknown. */
export function setAnnotation(actorId: string, annotation: Annotation): SetAnnotationCommand {
  return { type: "set_annotation", actorId, annotation };
}

export function orderCombatants(actorId: string, order: CombatantId[]): OrderCombatantsCommand {
  return { type: "order_combatants", actorId, order };
}

/**
 * End the round (a Tier-1 gameplay command): hard-rejected unless the round is complete.
 *
 * `controlDelta` (roll-free-apply): the caller
 * computes this via `@lancer-vtt/rules`'s `controlScoreDelta(state)` over the PRE-end-of-
 * round state and passes it through; the reducer applies it verbatim onto
 * `sitrepProgress.scores` when one exists (Control-seeded), and is a harmless no-op
 * otherwise (a no-`sitrepProgress` encounter has nothing to accumulate onto, so an
 * all-zero or even a nonzero delta computed for a non-Control sitrep is simply ignored —
 * `controlScoreDelta` itself already zeros for non-Control, this is defense in depth).
 * Omit the param entirely for a caller with no sitrep-awareness (existing callers/tests).
 */
/** END COMBAT: mark the fight over (GM-only). `at` is the caller's ISO timestamp. */
export function endCombat(actorId: string, at: string): EndCombatCommand {
  return { type: "end_combat", actorId, at };
}

/** REOPEN COMBAT: clear the fight-over marker (GM-only). */
export function reopenCombat(actorId: string): ReopenCombatCommand {
  return { type: "reopen_combat", actorId };
}

export function endRound(actorId: string, controlDelta?: Record<Side, number>): EndRoundCommand {
  return { type: "end_round", actorId, ...(controlDelta !== undefined ? { controlDelta } : {}) };
}

/**
 * Activate a unit — start its turn (a Tier-1 gameplay command): hard-rejected unless nobody
 * is mid-turn and the unit is alive, un-acted, and on the active side. Binds + refills the
 * A5 budget for the unit.
 */
export function activateUnit(actorId: string, combatantId: CombatantId): ActivateUnitCommand {
  return { type: "activate_unit", actorId, combatantId };
}

/** End a unit's turn (a Tier-1 gameplay command): hard-rejected unless that unit is mid-turn. */
export function endTurn(actorId: string, combatantId: CombatantId): EndTurnCommand {
  return { type: "end_turn", actorId, combatantId };
}

/**
 * Boost: a Quick action granting the active unit +Speed
 * of move budget. Hard-rejected (a logged no-op) unless `combatantId` is the active actor and
 * a Quick action remains; charges 1 action point and tops up `turnBudget.move` by Speed.
 * `choices` answers Boost's opt-in riders (`optIn:<name>`, a hardsuit's or jump jets' Fly).
 */
export function boost(actorId: string, combatantId: CombatantId, choices?: Record<string, string>): BoostCommand {
  return { type: "boost", actorId, combatantId, ...(choices !== undefined ? { choices } : {}) };
}

/**
 * Prepare: ready `held.readiedActionId`
 * (a v1 core quick verb) with a freeform trigger. Hard-rejected — a rules-layer reject
 * (v1 scope / status legality / Ordnance / Loading, checked by the room) or a domain reject
 * (not the active actor, no Quick action left, already used this turn, already holding,
 * mid-attack) — is a logged no-op. On success charges 1 action point, stamps the
 * once-per-turn ledger with `held.readiedActionId`, and arms `heldActions[combatantId]`.
 */
export function prepare(actorId: string, combatantId: CombatantId, held: HeldAction): PrepareCommand {
  return { type: "prepare", actorId, combatantId, held };
}

/**
 * Drop the hold — the preparer's voluntary release of a
 * held action (RAW: "you may voluntarily drop the hold to regain your reactions"). A no-op
 * (never rejects) when nothing is held.
 */
export function dropPrepare(actorId: string, combatantId: CombatantId): DropPrepareCommand {
  return { type: "drop_prepare", actorId, combatantId };
}

/**
 * Spend a per-round or per-scene synthetic action use. Self-enforcing (the reducer
 * rejects a spent use as a logged no-op — see `SpendActionUseCommand`'s doc). `max`
 * defaults to 1 (RAW's usual "once"). Real weapon `Limited`/granted-action content
 * reaches the SAME `checkActionAvailable` predicate this command's reducer case reads,
 * via different call sites.
 */
export function spendActionUse(args: {
  actorId: string;
  combatantId: CombatantId;
  actionId: string;
  grain: "round" | "scene";
  max?: number;
}): SpendActionUseCommand {
  const { actorId, combatantId, actionId, grain, max } = args;
  return { type: "spend_action_use", actorId, combatantId, actionId, grain, ...(max !== undefined ? { max } : {}) };
}

/**
 * The GM **set_activation override** (the Tier-2 force-apply command): set the whole
 * {@link ActivationState} wholesale (round + active side + acted set + both reaction
 * ledgers + the `idle`/`acting`-with-budget turn — all in one field since
 * `activation-state-machine`), bypassing all Tier-1 legality. The sole override primitive
 * (also the lossless inverse of every gameplay command). GM-only at the permission gate.
 */
export function setActivation(actorId: string, activation: ActivationState): SetActivationCommand {
  return { type: "set_activation", actorId, activation };
}

// ── grounded resolved-step commands ──────────────────────────

/**
 * Build an **`apply_resolved` command** carrying a single `resource_set` step.
 * Unlike `attack` (an *intent* the authority resolves), this is the resolved step
 * *directly* — the CLI is the thinnest driver of the grounded primitive, proving it
 * round-trips through the real ws → reducer → broadcast flow before any UI.
 * `prev` is captured from live state so the step's
 * inverse restores the exact prior value. The reducer folds it rules-free via
 * `applyResolved` and builds the inverse via `invertSteps`.
 */
export type ResourceSetArgs = {
  actorId: string;
  combatantId: CombatantId;
  key: string;
  val: number;
  prev: number;
};

export function resourceSet(args: ResourceSetArgs): ApplyResolvedCommand {
  const { actorId, combatantId, key, val, prev } = args;
  return {
    type: "apply_resolved",
    actorId,
    kind: "resource",
    steps: [{ op: "resource_set", target: combatantId, key, val, prev }],
  };
}

/**
 * Build an **`apply_resolved` command** carrying a single `resource_delta` step — the
 * self-inverting consume/refund shape (e.g. a Limited weapon firing decrements its
 * charge). Folded rules-free by the reducer.
 */
export type ResourceDeltaArgs = {
  actorId: string;
  combatantId: CombatantId;
  key: string;
  delta: number;
};

export function resourceDelta(args: ResourceDeltaArgs): ApplyResolvedCommand {
  const { actorId, combatantId, key, delta } = args;
  return {
    type: "apply_resolved",
    actorId,
    kind: "resource",
    steps: [{ op: "resource_delta", target: combatantId, key, delta }],
  };
}

// ── resolution intents ──────────────────────────────────────────────

/**
 * Build the **attack intent** (`RequestAttack`) the `attack` verb sends. Unlike the
 * manual commands above, this is NOT a reducer command: the client submits it and
 * the *authority* resolves it (rolls the dice → `apply_resolved`). It carries only
 * primitives — attacker/target ids, an optional weapon id, and the net
 * accuracy/difficulty the client declares. The shape is imported from `shared/`
 * (the wire-protocol home of intents), never inlined.
 */
export type RequestAttackArgs = {
  attacker: CombatantId;
  target: AttackTarget;
  /** More unit targets for a multi-target weapon (`--also`, repeatable) — mirrors {@link RequestAttack.alsoTargets}. */
  alsoTargets?: CombatantId[];
  accuracy: number;
  weapon?: string;
  profile?: string;
  /** Ranged-or-melee pick for an either-mode weapon (`--mode`) — mirrors {@link RequestAttack.mode}. */
  mode?: "melee" | "ranged";
  /** Aim direction for a directional Line/Cone area weapon. */
  toward?: WireCell;
  /** The recorded reaction-time direction answer (`--react-toward`) — mirrors {@link RequestAttack.reactionToward}. */
  reactionToward?: WireCell;
  /** Placement cells for an attack-fired area deploy (`--site`, repeatable) — mirrors {@link RequestAttack.sites}. */
  sites?: WireCell[];
  choices?: Record<string, string>;
  reaction?: boolean;
  tech?: boolean;
  /**
   * **Release a held action** — names the preparer whose armed
   * hold this attack is releasing (see {@link RequestAttack.releasedBy}). Absent ⇒ an ordinary
   * attack.
   */
  releasedBy?: CombatantId;
};

export function requestAttack(args: RequestAttackArgs): RequestAttack {
  const { attacker, target, alsoTargets, accuracy, weapon, profile, mode, toward, reactionToward, sites, choices, reaction, tech, releasedBy } = args;
  return {
    type: "request_attack",
    attacker,
    target,
    ...(alsoTargets && alsoTargets.length > 0 ? { alsoTargets } : {}),
    accuracy,
    ...(weapon ? { weapon } : {}),
    ...(profile ? { profile } : {}),
    ...(mode ? { mode } : {}),
    ...(toward ? { toward } : {}),
    ...(reactionToward ? { reactionToward } : {}),
    ...(sites && sites.length > 0 ? { sites } : {}),
    ...(choices && Object.keys(choices).length > 0 ? { choices } : {}),
    ...(reaction ? { reaction: true } : {}),
    ...(tech ? { tech: true } : {}),
    ...(releasedBy ? { releasedBy } : {}),
  };
}

/**
 * Build a **Barrage shot intent** (`RequestBarrage`) the `barrage` verb sends — ONE shot of a
 * sequential Barrage (a single weapon at a single target), resolved + committed immediately.
 * The authority auto-detects opener (charge the
 * Full action) vs continuation (no second charge) off its mid-attack lock. Like `requestAttack`
 * this is an *intent* the authority resolves (per-shot legality + range, then the resolution).
 * Imported from `shared/` (the wire-protocol home of intents), never inlined.
 */
export type RequestBarrageArgs = {
  attacker: CombatantId;
  weapon: string;
  target: AttackTarget;
  accuracy: number;
  profile?: string;
  choices?: Record<string, string>;
  /** The recorded reaction-time direction answer (`--react-toward`) — mirrors {@link RequestAttackArgs.reactionToward}. */
  reactionToward?: WireCell;
  /** The committed mount keys (`--mounts`) — {@link RequestBarrage.mounts}. */
  mounts?: string[];
  /** The Line/Cone aim direction (`--toward`) — {@link RequestBarrage.toward}. */
  toward?: WireCell;
  /** Area `deploy_object` placement cells (`--site`) — {@link RequestBarrage.sites}. */
  sites?: WireCell[];
  /** More unit targets for a multi-target weapon (`--also`, repeatable) — {@link RequestBarrage.alsoTargets}. */
  alsoTargets?: CombatantId[];
};

export function requestBarrage(args: RequestBarrageArgs): RequestBarrage {
  const { attacker, weapon, target, accuracy, profile, choices, reactionToward, mounts, toward, sites, alsoTargets } = args;
  return {
    type: "request_barrage",
    attacker,
    weapon,
    target,
    accuracy,
    ...(alsoTargets && alsoTargets.length > 0 ? { alsoTargets } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(mounts !== undefined ? { mounts } : {}),
    ...(toward !== undefined ? { toward } : {}),
    ...(sites !== undefined ? { sites } : {}),
    ...(choices && Object.keys(choices).length > 0 ? { choices } : {}),
    ...(reactionToward ? { reactionToward } : {}),
  };
}

/**
 * Build an **End Attack intent** (`EndAttack`) the `end-attack` verb sends — the explicit
 * abandon-after-one path, for any in-progress attack, not just Barrage:
 * it closes the attack's lock (no resolution, no further charge). The authority
 * verifies the actor is mid-attack. Imported from `shared/`.
 */
export function endAttack(attacker: CombatantId): EndAttack {
  return { type: "end_attack", attacker };
}

/**
 * Build a **Stop Barrage as Skirmish intent** (`StopBarrageAsSkirmish`) the `stop-as-skirmish`
 * verb sends — the "Stop Firing, converts to Skirmish" exit of a Barrage that fired on one mount
 * only. Imported from `shared/`.
 */
export function stopBarrageAsSkirmish(attacker: CombatantId): StopBarrageAsSkirmish {
  return { type: "stop_barrage_as_skirmish", attacker };
}

/**
 * Build the **Full Tech intent** (`RequestFullTech`) the `full-tech` verb sends — **sequential
 * per-pick resolution**, mirroring `requestBarrage`'s shape: **ONE** Quick Tech pick (a mech may
 * repeat the same option across a Full Tech's two picks, RAW Core p.71; an NPC may not, p.280), routed through the
 * `quickTechIntent` router, resolved + committed immediately. The authority auto-detects opener
 * (charge the Full
 * action) vs continuation (no second charge) off its mid-attack lock, exactly like Barrage. Like
 * `requestBarrage` this is an *intent* the authority resolves (per-pick legality, then the
 * resolution). Imported from `shared/`.
 */
export type RequestFullTechArgs = {
  actor: CombatantId;
  option: string;
  target: CombatantId;
  accuracy?: number;
  choices?: Record<string, string>;
};

export function requestFullTech(args: RequestFullTechArgs): RequestFullTech {
  const { actor, option, target, accuracy, choices } = args;
  return {
    type: "request_full_tech",
    actor,
    option,
    target,
    accuracy: accuracy ?? 0,
    ...(choices && Object.keys(choices).length > 0 ? { choices } : {}),
  };
}

/**
 * Build the **activate intent** (`RequestActivate`) the `activate` verb sends
 * — the effects engine's `action` kind. Like `requestAttack` this is an
 * *intent* the authority resolves: the actor activates an overlay `action` it owns
 * (named by `action`), and the authority interprets that action's authored effect into
 * resolved steps. `target` binds the action's `target` ref when it targets another
 * combatant; `choices` carries recorded `choose` decisions. Imported from
 * `shared/` (the wire-protocol home of intents), never inlined.
 */
export type RequestActivateArgs = {
  actor: CombatantId;
  action: string;
  target?: CombatantId;
  choices?: Record<string, string>;
  /** The recorded template-center cell for an **area** action (area-effects v1) — `--site`. */
  site?: Cell;
  /** The recorded direction cell for a line/cone area action (phase-2) — `--toward`. */
  toward?: Cell;
  /**
   * The player-picked cells for a **directed multi-pick placement** action (`deploy_object`'s
   * sections: Jericho's two cover sections, a turret drone's single spawn cell), in pick order —
   * every repeated `--site` occurrence (`encounter-cli.ts`'s `vActivate`).
   */
  sites?: Cell[];
};

export function requestActivate(args: RequestActivateArgs): RequestActivate {
  const { actor, action, target, choices, site, toward, sites } = args;
  return {
    type: "request_activate",
    actor,
    action,
    ...(target ? { target } : {}),
    ...(choices && Object.keys(choices).length > 0 ? { choices } : {}),
    ...(site ? { site } : {}),
    ...(toward ? { toward } : {}),
    ...(sites && sites.length > 0 ? { sites } : {}),
  };
}

/**
 * Build the **Stabilize intent** (`RequestStabilize`) the
 * `stabilize` verb sends — the mech self-maintenance **Full action**. Both the `primary`
 * (Cool | Patch) and the `secondary` (reload | clear_burn | clear_condition | end_save_effect)
 * are collected up front (one round-trip); the authority resolves them into one
 * `apply_resolved` charged as a single Full action. `secondaryStatus` names the condition /
 * save-effect to clear for the `clear_condition` / `end_save_effect` secondaries. Imported
 * from `shared/` (the wire-protocol home of intents), never inlined.
 */
export type RequestStabilizeArgs = {
  actor: CombatantId;
  primary: StabilizePrimary;
  secondary?: StabilizeSecondary;
  secondaryStatus?: string;
};

export function requestStabilize(args: RequestStabilizeArgs): RequestStabilize {
  const { actor, primary, secondary, secondaryStatus } = args;
  return {
    type: "request_stabilize",
    actor,
    primary,
    ...(secondary ? { secondary } : {}),
    ...(secondaryStatus ? { secondaryStatus } : {}),
  };
}

/**
 * Build the **Overcharge intent** (`RequestOvercharge`) the `overcharge`
 * verb sends — the mech reactor push (RAW Core p.78). Self-target only (a mech pushes its own
 * reactor); the authority rolls the escalating self-heat (1 → 1d3 → 1d6 → 1d6+4), runs it through
 * the A3 heat / Overheating path, advances the step, and grants +1 Quick action. Imported from
 * `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestOvercharge(actor: CombatantId): RequestOvercharge {
  return { type: "request_overcharge", actor };
}

/**
 * Build the **Hide intent** (`RequestHide`) the `hide` verb sends — the
 * mech stealth **Quick action**. Self-target only; the authority auto-checks the cover precondition
 * (`checkHideCover`) and lands the `Hidden` targeting-gate status on success. Imported from
 * `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestHide(actor: CombatantId): RequestHide {
  return { type: "request_hide", actor };
}


/**
 * Build the **Disengage intent** (`RequestDisengage`) the
 * `disengage` verb sends — the mech's movement-immunity **Full action** (Core Book p.74). Self-
 * target only; the authority carries no legality gate (unlike Hide) — it charges the Full action
 * and lands a first-class `Disengaged` status that suppresses the engagement mid-move stop and
 * gates a reaction attack targeting the actor. Imported from `shared/` (the wire-protocol home of
 * intents), never inlined.
 */
export function requestDisengage(actor: CombatantId): RequestDisengage {
  return { type: "request_disengage", actor };
}

/**
 * Build the **Shut Down intent** (`RequestShutDown`)
 * the `shutdown` verb sends — the mech's reactor self-shutdown **Quick action** (Core Book
 * p.71). Self-target only; the authority clears heat/Exposed, ends every tech-caused status,
 * and lands the composite `Shut Down` status (Stunned indefinitely + hard tech-immunity).
 * Imported from `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestShutDown(actor: CombatantId): RequestShutDown {
  return { type: "request_shutdown", actor };
}

/**
 * Build the **Boot Up intent** (`RequestBootUp`) the
 * `bootup` verb sends — the mech's reactor restart **Full action** (Core Book p.72): removes
 * the `Shut Down` status. Self-target only; the authority hard-rejects it when the actor isn't
 * Shut Down. Imported from `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestBootUp(actor: CombatantId): RequestBootUp {
  return { type: "request_boot_up", actor };
}

/**
 * Build the **Engage COMP/CON intent** (`RequestEngageCompCon`, `ai-cascade-subsystem` P3,
 * R6/R8) the `engage-compcon` verb sends — the mech's protocol handoff to its own COMP/CON
 * (Core Book p.71): **0 action points**. Self-target only; the authority hard-rejects it
 * when the actor carries no cascade-immune AI system (`tg_ai` + `tg_no_cascade`), or is
 * already Engaged (idempotent). Lands the `"COMP/CON Engaged"` status.
 */
export function requestEngageCompCon(actor: CombatantId): RequestEngageCompCon {
  return { type: "request_engage_compcon", actor };
}

/** Build the **take control back from COMP/CON** intent the `take-back-compcon` verb sends (Core p.106, a protocol). */
export function requestTakeBackCompCon(actor: CombatantId): RequestTakeBackCompCon {
  return { type: "request_take_back_compcon", actor };
}

/**
 * Build the **Self-Destruct intent** (`RequestSelfDestruct`) the `self-destruct` verb sends —
 * the mech's reactor
 * self-destruct **Quick action** (Core Book pp.71-72): arms (or re-arms) the reactor-meltdown
 * countdown to `at` turns (1..3, RAW's "your choice" of detonation timing). `at` is the verb's
 * `--at` flag and its JSON output key; the wire field it lands in is `countdown`. Self-target only;
 * the authority ticks the countdown at this mech's own next `activate_unit` and detonates at
 * THAT turn's end. Imported from `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestSelfDestruct(actor: CombatantId, at: number): RequestSelfDestruct {
  return { type: "request_self_destruct", actor, countdown: at };
}

/**
 * Build the **Dismount intent** (`RequestDismount`) the
 * `dismount` verb sends — the mech's pilot-ejection **Full action** (Core Book p.70): the pilot
 * climbs out to the adjacent `at` cell, the mech gains `Unpiloted`, and the mech's turn ends
 * (Option A). `actor` is the MECH. Imported from `shared/` (the wire-protocol home of intents),
 * never inlined.
 */
export function requestDismount(actor: CombatantId, at: Cell): RequestDismount {
  return { type: "request_dismount", actor, at: at as WireCell };
}

/**
 * Build the **Eject intent** (`RequestEject`) the `eject` verb
 * sends — the mech's pilot-ejection **Quick action** (Core Book p.70): the pilot is flung to the
 * `at` cell (within fly 6), the mech gains `Unpiloted` + `Impaired` + the Eject lockout, and the
 * mech's turn ends (Option A). `actor` is the MECH. Imported from `shared/`, never inlined.
 */
export function requestEject(actor: CombatantId, at: Cell): RequestEject {
  return { type: "request_eject", actor, at: at as WireCell };
}

/**
 * Build the **Mount intent** (`RequestMount`) the `mount` verb
 * sends — the on-foot pilot's own **Full action** (Core Book p.70): climb back into its own
 * adjacent Unpiloted mech `mechId`, clearing `Unpiloted` and removing the pilot combatant.
 * `actor` is the PILOT (never the mech). Imported from `shared/`, never inlined.
 */
export function requestMount(actor: CombatantId, mechId: CombatantId): RequestMount {
  return { type: "request_mount", actor, mechId };
}

/**
 * Build the **Reload intent** (`RequestReload`) the `reload`
 * verb sends — the on-foot pilot's own **Quick action** (Core Book p.75): clears the named (or,
 * absent a name, FIRST) Loading pilot weapon's `loaded:<instanceKey>` resource, making it usable
 * again. `actor` is the PILOT (self-target only). Imported from `shared/`, never inlined.
 */
export function requestReload(actor: CombatantId, weapon?: string): RequestReload {
  return { type: "request_reload", actor, ...(weapon !== undefined ? { weapon } : {}) };
}

/**
 * Build the **Search intent** (`RequestSearch`) the `search`
 * verb sends — the mech stealth-countering **Quick action**. The authority gates budget → Sensors
 * range → line of sight (each a hard-reject before any dice), then draws the RAW opposed contest
 * (`1d20 + systems` vs `1d20 + agility`, initiator wins ties) non-interactively and reveals the
 * target on a searcher win or tie. Imported from `shared/` (the wire-protocol home of intents),
 * never inlined.
 */
export function requestSearch(actor: CombatantId, target: CombatantId): RequestSearch {
  return { type: "request_search", actor, target };
}

/** Named arguments for {@link requestDeployDrone} (`max-params`-3 discipline). */
export type RequestDeployDroneArgs = {
  mintedId: CombatantId;
  name: string;
  at: Cell;
}

/**
 * Build the **Deploy Drone intent** (`RequestDeployDrone`) the
 * `deploy-drone` verb sends — the owner's **Quick action** (Core Book p.105): spawns a fresh
 * SIZE-½ drone `mintedId`/`name` at the adjacent free cell `at`, controlled by the SAME slot
 * that controls `actor`. `actor` is the deploying mech/pilot. Imported from `shared/` (the
 * wire-protocol home of intents), never inlined.
 */
export function requestDeployDrone(actor: CombatantId, args: RequestDeployDroneArgs): RequestDeployDrone {
  return { type: "request_deploy_drone", actor, mintedId: args.mintedId, name: args.name, at: args.at as WireCell };
}

/**
 * Named arguments for {@link requestDeployMine} (`max-params`-3 discipline). Two mutually-
 * exclusive payload shapes: supply `gearId` for the item-derived path (the authority derives
 * `burstRadius`/`damage`/`damageType`/`saveAxis`/
 * `saveDc` off that pilot-gear id's own compendium data — the fields below are not sent), or
 * supply `burstRadius`/`damage`/`damageType` (optionally `saveAxis`+`saveDc`) for the original
 * caller-specified path.
 */
export type RequestDeployMineArgs = {
  mintedId: CombatantId;
  name: string;
  at: Cell;
  gearId?: string;
  burstRadius?: number;
  damage?: number;
  damageType?: MineDamageType;
  saveAxis?: string;
  saveDc?: number;
}

/**
 * Build the **Deploy Mine intent** (`RequestDeployMine`) the `deploy-mine` verb sends — the
 * owner's **Quick action** (Core Book p.106): spawns a fresh hidden mine `mintedId`/`name`
 * at the adjacent, non-mine-adjacent free cell `at`. When `args.gearId` is set, the authority
 * DERIVES the detonation payload from that pilot-gear item's own `deployables[0]` data — any
 * `burstRadius`/`damage`/`damageType`/`saveAxis`/`saveDc` also passed are ignored server-side.
 * Otherwise carries the caller-authored detonation payload (`burstRadius`/`damage`/
 * `damageType`, optional `saveAxis`+`saveDc`). `mineProfile.deployedBy` and `controllerSlotId`
 * are stamped server-side from `actor` — never client-supplied. Imported from `shared/`, never
 * inlined.
 */
export function requestDeployMine(actor: CombatantId, args: RequestDeployMineArgs): RequestDeployMine {
  return {
    type: "request_deploy_mine",
    actor,
    mintedId: args.mintedId,
    name: args.name,
    at: args.at as WireCell,
    ...(args.gearId !== undefined ? { gearId: args.gearId } : {}),
    ...(args.burstRadius !== undefined ? { burstRadius: args.burstRadius } : {}),
    ...(args.damage !== undefined ? { damage: args.damage } : {}),
    ...(args.damageType !== undefined ? { damageType: args.damageType } : {}),
    ...(args.saveAxis !== undefined ? { saveAxis: args.saveAxis } : {}),
    ...(args.saveDc !== undefined ? { saveDc: args.saveDc } : {}),
  };
}

/**
 * Build the **Detect Mine intent** (`RequestDetectMine`) the
 * `detect-mine` verb sends — the searcher's **Quick action** (Core Book p.106): an AREA-shaped
 * SYSTEMS-vs-DC sweep within `actor`'s own Sensors, carrying no mine id. Imported from
 * `shared/`, never inlined.
 */
export function requestDetectMine(actor: CombatantId): RequestDetectMine {
  return { type: "request_detect_mine", actor };
}

/**
 * Build the **Disarm Mine intent** (`RequestDisarmMine`) the
 * `disarm-mine` verb sends — the disarmer's **Quick action** (Core Book p.106): a SYSTEMS-vs-DC
 * check against the adjacent `target` mine; success removes it, failure detonates it. Imported
 * from `shared/`, never inlined.
 */
export function requestDisarmMine(actor: CombatantId, target: CombatantId): RequestDisarmMine {
  return { type: "request_disarm_mine", actor, target };
}

/**
 * Build the **Detonate Mine intent** (`RequestDetonateMine`) the
 * `detonate-mine` verb sends — the deployer's own **Quick action** (Core Book p.106,
 * "This charge must be remotely detonated as a quick action"): a **remote-only** manual
 * detonation of `target`, no adjacency/range requirement. The authority verifies `target` is
 * a live mine `actor` itself deployed (`mineProfile.deployedBy === actor`, server-verified —
 * never trust a wire-claimed ownership) before firing the identical `resolveMineDetonation`
 * burst the proximity-trigger sweep uses. Imported from `shared/`, never inlined.
 */
export function requestDetonateMine(actor: CombatantId, target: CombatantId): RequestDetonateMine {
  return { type: "request_detonate_mine", actor, target };
}

/**
 * Build the **Grapple-break intent** (`RequestGrappleBreak`) the `grapple-break` verb
 * sends — the defender's contested-HULL **Quick
 * action** (Core Book p.72). The authority reads `actor`'s `Grappled.partner` off its own
 * statuses, resolves `1d20 + hull` vs `1d20 + hull` (breaker wins ties), and on a breaker
 * win-or-tie clears `Grappled` on both. Imported from `shared/` (the wire-protocol home of
 * intents), never inlined.
 */
export function requestGrappleBreak(actor: CombatantId): RequestGrappleBreak {
  return { type: "request_grapple_break", actor };
}

/**
 * Build the **Grapple-contest intent** (`RequestGrappleContest`) the `grapple-contest`
 * verb sends — the same-Size
 * turn-start contested-HULL tiebreak (Core Book p.69, RAW-free). The authority reads `actor`'s
 * `Grappled.partner`, resolves `1d20 + hull` vs `1d20 + hull` (dispatcher wins ties), and
 * (re-)stamps the persistent `Grapple Dominance` marker on the winner, re-syncing the loser's
 * grapple-caused Immobilized. Imported from `shared/` (the wire-protocol home of intents), never
 * inlined.
 */
export function requestGrappleContest(actor: CombatantId): RequestGrappleContest {
  return { type: "request_grapple_contest", actor };
}

/**
 * Build the **Grapple-release intent** (`RequestGrappleRelease`) the `grapple-release`
 * verb sends — the attacker's unconditional **free
 * action** to end a grapple it initiated (Core Book p.72): no roll, clears `Grappled` on both.
 * Imported from `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestGrappleRelease(actor: CombatantId): RequestGrappleRelease {
  return { type: "request_grapple_release", actor };
}


/**
 * Build the **Jockey intent** (`RequestJockey`) the
 * `jockey` verb sends — the on-foot pilot's contested-GRIT **Full action** attach attempt
 * against an adjacent enemy mech (Core Book p.75). The authority resolves `1d20 + hull` (GRIT)
 * vs `1d20 + hull` (rider wins ties) and, on a win-or-tie, lands the paired `Jockeying`/
 * `Jockeyed` markers and assigns the rider's position onto the mech's cell. Imported from
 * `shared/` (the wire-protocol home of intents), never inlined.
 */
export function requestJockey(actor: CombatantId, target: CombatantId): RequestJockey {
  return { type: "request_jockey", actor, target };
}

/**
 * Build the **Jockey menu intent** (`RequestJockeyMenu`)
 * the `jockey-menu` verb sends — a jockeying rider's repeatable **Full action**
 * (Core Book p.75): `"distract"` (Impaired + Slowed on the carrier until end of its next
 * turn), `"shred"` (2 heat), or `"damage"` (4 kinetic, armor-mitigated). Imported from
 * `shared/`, never inlined.
 *
 * `choices` is the recorded-prompt-answer map, unrelated to `choice` despite the names (see the
 * wire type's own doc): the Damage option's cascade can halt on the CARRIER's System Trauma pick,
 * so the verb needs an answer channel or a CLI user could never complete that resolution.
 */
export function requestJockeyMenu(actor: CombatantId, choice: "distract" | "shred" | "damage", choices?: Record<string, string>): RequestJockeyMenu {
  return { type: "request_jockey_menu", actor, choice, ...(choices ? { choices } : {}) };
}

/**
 * **GM-adjudicated damage** — apply `amount` pre-mitigation damage of `damageType` to `target`
 * through the engine's real damage path (armor/AP, Resistance, Overshield, the Burn mark, the
 * Heat→Overheating cascade, the Structure cascade, and destruction as a consequence).
 *
 * `amount` is PRE-mitigation, exactly like a weapon's rolled damage: armor comes off after, unless
 * `ap` is set or the type ignores armor (burn/heat always do). There is no attacker — this is
 * GM fiat — which is why the builder takes no actor and the intent is GM-only server-side.
 */
export function requestGmDamage(args: { target: CombatantId; amount: number; damageType: GmDamageType; ap?: boolean; choices?: Record<string, string> }): RequestGmDamage {
  const { target, amount, damageType, ap, choices } = args;
  return {
    type: "request_gm_damage",
    target,
    amount,
    damageType,
    ...(ap === true ? { ap: true } : {}),
    ...(choices !== undefined && Object.keys(choices).length > 0 ? { choices } : {}),
  };
}

/**
 * Build the **Ride intent** (`RequestRide`, RAW Core p.70) the `ride` verb sends — the
 * on-foot pilot's consent-based allied MOUNT
 * **Full action**: climb onto an adjacent, SAME-SIDE willing ally mech. Structurally Jockey's
 * sibling with the side gate INVERTED (same-side required, not mismatch) and NO contest — the
 * authority attaches unconditionally (no dice), landing the paired `Riding`/`Ridden` markers
 * and assigning the rider's position onto the mech's cell. Imported from `shared/` (the
 * wire-protocol home of intents), never inlined.
 */
export function requestRide(actor: CombatantId, target: CombatantId): RequestRide {
  return { type: "request_ride", actor, target };
}

/**
 * Build the **Ride-Dismount intent** (`RequestRideDismount`, RAW Core p.70) the
 * `ride-dismount` verb sends — the riding rider's own explicit
 * allied-DISMOUNT **Full action**: climb off its willing ally's mech onto the player-chosen,
 * adjacent `at` cell (rejected before any dice if it isn't a free adjacent space). Clears the
 * `Riding`/`Ridden` pair and moves the rider there via a plain assignment (never `move_token` —
 * spends no movement budget). Imported from `shared/` (the wire-protocol home of intents),
 * never inlined.
 */
export function requestRideDismount(actor: CombatantId, at: Cell): RequestRideDismount {
  return { type: "request_ride_dismount", actor, at: at as WireCell };
}

/**
 * Build the **shake-off intent** (`RequestShakeOff`) the
 * `shake-off` verb sends — the Jockeyed carrier's own contested-HULL **Full action**
 * (Core Book p.75): `1d20 + hull` (the carrier is the challenger this time) vs `1d20 + hull`
 * (GRIT); on a carrier win-or-tie, both `Jockeying`/`Jockeyed` markers clear. Imported from
 * `shared/`, never inlined.
 */
export function requestShakeOff(actor: CombatantId): RequestShakeOff {
  return { type: "request_shake_off", actor };
}
