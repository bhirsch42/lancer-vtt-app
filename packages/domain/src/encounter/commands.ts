/**
 * Encounter command variants — the reified, serializable state mutations for the
 * **manual** combat tracker.
 *
 * Mirrors the roster command design exactly:
 *   - **fine-grained & semantic** (`set_hp`, `apply_status`, `activate_unit`, …),
 *     never a coarse `update_combatant {patch}` (diff inverses give meaningless
 *     undo labels — the roster explicitly rejected that and so do we);
 *   - each is a plain, JSON-round-trippable object discriminated on `type`,
 *     carrying the `actorId` that issued it (per-actor undo keys off it);
 *   - ids that name freshly-created objects (`combatantId`) are **minted by the
 *     caller and carried in the command**, not generated inside the reducer (the
 *     reducer stays pure/deterministic, and `add`'s inverse — `remove` — must
 *     name exactly what was added).
 *
 * **This is the manual tier** (loose validation: bounds/sanity, no Lancer combat
 * math). *Resolution* commands (`apply_resolved` and friends) are siblings in this
 * same union + reducer; the union must stay open to new variants (no closed-world
 * assumptions).
 *
 * **Frozen base:** the `add_combatant` command carries an already-built
 * {@link Combatant} (frozen `base` snapshotted by a spawn adapter in
 * `@lancer-vtt/rules`, *outside* the reducer). The reducer never runs `compute`
 * or reads the compendium for stats — it just splices the pre-built combatant in.
 * This keeps `@lancer-vtt/domain` free of any dependency on `@lancer-vtt/rules`
 * (the same one-way dependency the roster enforces).
 */

import type { Batch, GridMode } from "@lancer-vtt/shared";
import type { ActivationState, AffordanceStateEntry, Annotation, AnnotationId, Cell, Combatant, CombatantBase, CombatantCurrent, CombatantId, DisclosureLevel, EncounterEnvironment, EncounterGround, HeldAction, Room, RoomId, Side, SitrepConfig, SitrepProgress, RulingSpec, SplitMove, StatusExpiry, StatusInstance, EventEnd } from "./types";
import type { ResolvedStep } from "./steps";
import type { TerrainCell, EdgeTerrain, TerrainMap, EdgeMap } from "./terrain";

// ── combatant lifecycle ────────────────────────────────────────────────────────

/**
 * Add a pre-built combatant to the encounter (and append it to the turn order).
 * The `combatant` payload is built by a spawn adapter (mech/npc) at the call
 * site — the reducer freezes nothing itself, it splices the already-frozen base
 * in. Its inverse is `remove_combatant`.
 */
export type AddCombatantCommand = {
  type: "add_combatant";
  actorId: string;
  combatant: Combatant;
}

/**
 * Remove a combatant from the encounter (and from the turn order). Reachable
 * directly; also the inverse of `add_combatant`. Its own inverse is the internal
 * `restore_combatant` capturing the removed combatant + its order position
 * (lossless — see the roster's `delete`/`restore` pattern).
 */
export type RemoveCombatantCommand = {
  type: "remove_combatant";
  actorId: string;
  combatantId: CombatantId;
}

// ── tracked-value mutations ──────────────────────────────────────────────────────

/** Set a combatant's current HP to an absolute value (clamped to `[0, maxHp]`). */
export type SetHpCommand = {
  type: "set_hp";
  actorId: string;
  combatantId: CombatantId;
  hp: number;
}

/**
 * Set a combatant's current heat to an absolute value (clamped to
 * `[0, maxHeat]`). Rejected if the combatant has no heat track
 * (`base.maxHeat === undefined`, i.e. non-mech/non-heat-bearing kinds).
 */
export type SetHeatCommand = {
  type: "set_heat";
  actorId: string;
  combatantId: CombatantId;
  heat: number;
}

/**
 * GM setters for the rest of a unit's tracked state (`gm-state-setters`): absolute values, the
 * `set_hp`/`set_heat` shape, for re-creating an encounter exactly. Each inverts to
 * `restore_combatant_base` (a byte-exact snapshot of the prior `base` + `current`). GM-only at the
 * permission gate: a player's structure, stress and burn move through the rules, not by fiat.
 */

/**
 * Set a combatant's current structure (clamped to `[0, maxStructure]`). Rejected if the
 * combatant has no structure track (`base.maxStructure === undefined`).
 */
export type SetStructureCommand = {
  type: "set_structure";
  actorId: string;
  combatantId: CombatantId;
  structure: number;
}

/** Set a combatant's current stress (clamped to `[0, maxStress]`). Rejected with no stress track. */
export type SetStressCommand = {
  type: "set_stress";
  actorId: string;
  combatantId: CombatantId;
  stress: number;
}

/** Set a combatant's current burn (floored at 0; burn has no maximum). */
export type SetBurnCommand = {
  type: "set_burn";
  actorId: string;
  combatantId: CombatantId;
  burn: number;
}

/**
 * Set one entry of a combatant's `current.affordanceState` — the per-affordance use and
 * discharge ledger (`decisions/0176`) — to exactly `entry`. An omitted or empty `entry` clears
 * the key. `key` is an affordance record's `key` or a weapon instance key; it is not checked
 * against the frozen table, so the GM can restore a ledger for any key the engine reads. When
 * `key` names a frozen affordance whose `limited.pool` differs from it (every item-level Limited
 * system), `uses` lands on the pool slot, which is where `spend_action_use` and the pool readers
 * count it, and only `discharged` stays on `key`.
 */
export type SetAffordanceStateCommand = {
  type: "set_affordance_state";
  actorId: string;
  combatantId: CombatantId;
  key: string;
  entry?: AffordanceStateEntry;
}

/**
 * **The GM reload setter** (`decisions/0209`): set one of a combatant's Loading weapons loaded or
 * unloaded by fiat, for "the reload didn't go through". `weapon` is the weapon's instance key
 * (`weaponInstanceKey`); it must name a frozen `loading` weapon. Writes
 * `current.resources[loadedResourceKey(weapon)]`. GM-only manual tier, like `set_affordance_state`.
 */
export type SetWeaponLoadedCommand = {
  type: "set_weapon_loaded";
  actorId: string;
  combatantId: CombatantId;
  weapon: string;
  loaded: boolean;
}

/** Add a status/condition name to a combatant. Rejected if already present (by name). */
export type ApplyStatusCommand = {
  type: "apply_status";
  actorId: string;
  combatantId: CombatantId;
  status: string;
  /**
   * The instance's **expiry descriptor**. Optional — a manual GM-applied status omits
   * it and defaults to the status's fixed RAW duration (`rawStatusDefaults`: Braced, Power
   * Up), else `"until_removed"` (the descriptive manual-tier behavior). A
   * driver that wants a timed status sets it.
   */
  expiry?: StatusExpiry;
  /**
   * The instance's **application turn**, carried verbatim onto
   * {@link ../encounter/types StatusInstance.appliedTurn}. Set by `remove_status`'s own
   * inverse-builder (restoring a captured instance's exact stamp on undo), or by a driver that
   * wants the next-turn fix live on a fresh apply. **Never defaulted by the reducer** — see
   * {@link ../encounter/types makeStatusInstance} for why (`decisions/0132`).
   */
  appliedTurn?: number;
  /**
   * The **paired combatant** this instance's relationship points at — mirrors the
   * `add_status` atom's own `partner` (Grapple/Argonaut Shield). Lets a GM/CLI-driven manual
   * status carry a relationship pointer too (a plain GM-settable `partner`-carrying status,
   * no new relationship state shape). Omitted on every status that isn't a paired
   * relationship.
   */
  partner?: CombatantId;
  /**
   * The **applying combatant** this instance's `source` points at — mirrors the `add_status`
   * atom's own auto-stamped `source`. {@link ../encounter/types StatusInstance.source} drives
   * `source_next_turn_end` expiry and is read by the authored-offer gate, and a source-less
   * instance has no one to route a third-party offer to — so this field is what lets a GM
   * stand up a source-scoped mark (e.g. the Exemplar's Mark) manually, the same way `partner`
   * lets a GM stand up a relationship pointer manually. Omitted on every status a GM applies
   * with no particular applying combatant in mind (the default).
   */
  source?: CombatantId;
  /**
   * The instance's {@link ../encounter/types StatusInstance.weapon} — the follow-up
   * reservation's weapon-instance pin. Set ONLY by `remove_status`'s own inverse-builder
   * (restoring a captured instance verbatim on undo); a fresh manual GM `apply_status` has no
   * weapon to pin and omits it. Part of the lossless-capture set below — see
   * {@link ./handlers/context _EveryStatusInstanceFacetRestored}.
   */
  weapon?: string;
  /**
   * The instance's {@link ../encounter/types StatusInstance.cause} — the tech-provenance tag
   * Shut Down reads to end "tech-caused statuses" by origin rather than by name. Set ONLY by
   * `remove_status`'s own inverse-builder; a fresh manual GM apply omits it.
   */
  cause?: "tech";
  /**
   * The instance's {@link ../encounter/types StatusInstance.suspended} — the frozen-expiry
   * flag. Set ONLY by `remove_status`'s own inverse-builder, so removing a suspended instance
   * and undoing that removal restores it still suspended. A fresh manual GM apply omits it
   * (nothing is suspended at the moment it is applied).
   */
  suspended?: boolean;
  /**
   * The instance's {@link ../encounter/types StatusInstance.ruling} — the GM's ad-hoc ruling.
   * Set ONLY by `remove_status`'s own inverse-builder: a *fresh*
   * ruling is minted by the GM-only `grant_ruling` command, never by `apply_status`, which is
   * `"player-conditional"` and would let a player mint real mechanics on their own unit.
   */
  ruling?: RulingSpec;
  /** The instance's {@link ../encounter/types StatusInstance.endsOn}. Set ONLY by `remove_status`'s own inverse-builder. */
  endsOn?: EventEnd[];
}

/** Remove a status/condition name from a combatant. Rejected if not present. */
export type RemoveStatusCommand = {
  type: "remove_status";
  actorId: string;
  combatantId: CombatantId;
  status: string;
}

/** Rename a combatant (free text). */
export type SetCombatantNameCommand = {
  type: "set_combatant_name";
  actorId: string;
  combatantId: CombatantId;
  name: string;
}

/**
 * **GM concealment marker** — set/clear a combatant's
 * {@link Combatant.concealed} flag. GM-only (gated in `canIssueEncounter`,
 * modeled on `edit_combatant_base`): this is a *projection* fact, never a game
 * rule — a concealed combatant is broadcast-time absent from every player's
 * client (`visibleTo`/`projectEncounterFor`, `./projection.ts`) while the GM
 * still sees it in full. **Symmetric inverse**: like `set_combatant_name`, undo
 * is the same command type carrying the prior boolean value (no separate
 * `restore_*` command needed — a boolean flip round-trips losslessly on its own).
 */
export type SetConcealedCommand = {
  type: "set_concealed";
  actorId: string;
  combatantId: CombatantId;
  concealed: boolean;
}

/**
 * **GM manual disclosure control** — set (or clear) a combatant's
 * {@link Combatant.disclosure} level. GM-only (gated in `canIssueEncounter`,
 * mirrors {@link SetConcealedCommand}): a *projection* fact, never a game rule.
 *
 * **Self-restoring inverse**, exactly like `set_concealed`, generalized from a
 * 2-state boolean to a 3-state-plus-unset enum: undo is the SAME command type
 * carrying the prior value. `disclosure` is optional so the inverse can losslessly
 * restore "never set" (`undefined`) when this is the combatant's first-ever
 * disclosure change — the GM-facing verb (CLI/UI) only ever supplies one of the
 * three explicit levels; an omitted `disclosure` shows up only as that inverse.
 *
 * **One field, two writers:** this is the MANUAL writer; a successful Scan's reveal
 * step is the other. Both converge on the same {@link ../types withDisclosureLevel}
 * reducer helper this command's reducer case uses, rather than duplicating the mutation.
 */
export type SetDisclosureCommand = {
  type: "set_disclosure";
  actorId: string;
  combatantId: CombatantId;
  disclosure?: DisclosureLevel;
}

/**
 * **GM-set token image** — set (or clear) a combatant's {@link Combatant.tokenImage}, the picture
 * its board token shows (`projects/token-art.md` Phase 3). GM-only (gated in `canIssueEncounter`,
 * mirrors {@link SetDisclosureCommand}): a display fact, never a game rule. It covers NPCs, objects
 * and deployables, which have no roster art, and overrides a mech's or pilot's roster art too.
 *
 * `image` is a server-relative URL, normally one the upload service returned
 * (`/api/uploads/token-images/<id>.<ext>?v=…`). Omitted or `""` clears the field, so the token falls
 * back to its roster/chassis/generic art. **Self-restoring inverse**: undo is the SAME command type
 * carrying the prior value (omitted when there was none), exactly like `set_disclosure`.
 */
export type SetTokenImageCommand = {
  type: "set_token_image";
  actorId: string;
  combatantId: CombatantId;
  image?: string;
}

/**
 * **GM per-encounter live-HP policy** — set (or clear) {@link EncounterState.showEnemyHp}.
 * GM-only (mirrors {@link SetConcealedCommand}/{@link SetDisclosureCommand}):
 * an encounter-level projection fact (no `combatantId` — it isn't per-combatant),
 * governing only whether a `disclosure === "full"` hostile's CURRENT HP streams
 * live to players; the frozen base stats `"full"` reveals are unaffected.
 *
 * **Self-restoring inverse**: undo is the SAME command type carrying the prior
 * boolean, defaulting an unset field to `false` — exactly `set_concealed`'s
 * `?? false` discipline, generalized to the encounter level.
 */
export type SetHpDisclosureCommand = {
  type: "set_hp_disclosure";
  actorId: string;
  showEnemyHp: boolean;
}

/**
 * **End the fight** (GM-only). Stamps `combatEndedAt = at` and leaves everything else as it
 * stood: the map, positions, wear and the activation state. After it the turn, activation and
 * action-economy commands are refused (`COMBAT_PLAY_COMMANDS`, `./combatOver.ts`) and the room
 * refuses resolution intents; GM edits stay open for the wrap-up. `at` is minted by the caller
 * (the reducer stays deterministic). Rejected when the fight is already over. Its inverse is
 * `reopen_combat`.
 *
 * This is the seam a fight's end hangs off: the END COMBAT panel (with or without the roster
 * commit) and `lvtt encounter end [--commit]` both issue it.
 */
export type EndCombatCommand = {
  type: "end_combat";
  actorId: string;
  at: string;
}

/**
 * **Reopen the fight** (GM-only): clear `combatEndedAt`, so the turn commands and intents apply
 * again. Public, not inverse-only: the GM's REOPEN COMBAT and `lvtt encounter reopen` send it
 * directly, because undoing the `end_combat` only works while nothing has landed on the GM's stack
 * since. It is also `end_combat`'s inverse; its own inverse is `end_combat` carrying the prior
 * stamp. Rejected while the fight is live.
 */
export type ReopenCombatCommand = {
  type: "reopen_combat";
  actorId: string;
}

/** Rename the **encounter** itself (the editor's name field; GM-only). Free text, non-empty. */
export type RenameEncounterCommand = {
  type: "rename_encounter";
  actorId: string;
  name: string;
}

/**
 * Set the **encounter's grid mode** (the editor's mode picker; GM-only). The reducer accepts any
 * known {@link GridMode} (so undo round-trips); the "v1 supports 2d-square only" policy is enforced
 * at the user-facing entry points (the create endpoint + the editor's picker), not the reducer wall.
 */
export type SetGridModeCommand = {
  type: "set_grid_mode";
  actorId: string;
  gridMode: GridMode;
}

/**
 * **Resize the 2d-square grid** to `width` × `height` cells (the COMBAT.app tool-panel's
 * grid-dimensions control; GM-only). Sets the encounter's {@link EncounterState.gridWidth}/
 * {@link EncounterState.gridHeight} — the square map's own extent, distinct from the hex-disk
 * `mapRadius` (which keeps bounding the hex-coordinate placement system; this resize does NOT
 * touch it). Each dimension must be an integer in `[MIN_GRID_DIM, MAX_GRID_DIM]` — the reducer
 * is the wall. Its inverse is a symmetric `resize_grid` carrying the prior *effective* extent
 * (read through {@link gridExtent}, so undoing a first-ever resize restores the inscribed-disk
 * default rather than leaving `undefined`).
 */
export type ResizeGridCommand = {
  type: "resize_grid";
  actorId: string;
  /** New column count (cells wide). Integer in `[MIN_GRID_DIM, MAX_GRID_DIM]`. */
  width: number;
  /** New row count (cells tall). Integer in `[MIN_GRID_DIM, MAX_GRID_DIM]`. */
  height: number;
}

/**
 * **Set (or clear) the encounter's environment/hazard tag** (the COMBAT.app TERRAIN
 * window's Environment section; GM-only). Without this command the `scene_environment`
 * predicate is unreachable. `environment: null` clears back to "no special environment." The reducer
 * accepts any known {@link EncounterEnvironment} (or `null`) so undo round-trips; its
 * inverse is a symmetric `set_environment` carrying the prior value.
 */
export type SetEnvironmentCommand = {
  type: "set_environment";
  actorId: string;
  environment: EncounterEnvironment | null;
}

/**
 * **Set (or clear) the encounter's map ground** (`terrain-tile-art` ruling 8; the TERRAIN window's
 * Ground picker, `lvtt encounter ground`; GM-only). `ground: null` clears back to the default
 * (forest floor). Art only — no rule reads it. Its inverse is a symmetric `set_ground` carrying the
 * prior value, `null` when none was set, like {@link SetEnvironmentCommand}.
 */
export type SetGroundCommand = {
  type: "set_ground";
  actorId: string;
  ground: EncounterGround | null;
};

/**
 * **Author (or clear) the encounter's sitrep** (Core pp. 267–273; GM-only). Authors the
 * **whole** {@link SitrepConfig} in bulk — type, zones, round limit, optional objective
 * id — replacing whatever was set before; per-zone edit commands are a later nicety.
 * `sitrep: null` clears back to **deathmatch** (RAW's "no printed sitrep" default).
 * Mirrors {@link SetEnvironmentCommand}'s `T | null` clear-payload shape: the field is
 * mandatory (every issue states its intent — set to a config, or clear) rather than
 * optional.
 *
 * The reducer also seeds/clears {@link ../types EncounterState.sitrepProgress}
 * alongside `sitrep` (Control ⇒ `{ pc: 0, npc: 0 }`; every other type ⇒ absent —
 * see {@link ../types SitrepProgress}). **Re-authoring an already-set sitrep always
 * reseeds progress from scratch**, so any OTHER mutator of `sitrepProgress` (today:
 * `end_round`'s per-round Control scoring) must reconcile its own inverse against
 * these reseed-on-reauthor semantics.
 *
 * **Self-restoring inverse**: undo is the SAME command type carrying the prior
 * `sitrep` (or `null` if it was previously unset) — symmetric with
 * `set_environment`. Applying that inverse re-derives the prior `sitrepProgress`
 * via the same seeding rule; that round-trips exactly only while `sitrepProgress`
 * stays a pure function of `sitrep`, which is why the caveat above matters.
 */
export type SetSitrepCommand = {
  type: "set_sitrep";
  actorId: string;
  sitrep: SitrepConfig | null;
}

/**
 * **Edit a combatant's frozen base mid-fight** — a **manual-tier** command that
 * replaces the combatant's whole `base` stat block (`maxHp`, weapons, armor, …) in
 * the **live encounter only** — e.g. a GM hands a mech a combat-only weapon mid-combat.
 *
 * This is the one sanctioned crack in the otherwise-frozen base (see {@link
 * CombatantBase}): the base is immutable *except* through this logged command.
 * The edit is appended to the encounter forward-log as a `manual`-tier entry
 * carrying the new base, so **replay reproduces the edited base** — the base stays
 * "frozen" everywhere the resolution reducer reads it *between* logged edits
 * (replay determinism preserved). Its inverse is a `restore_combatant_base`
 * capturing the prior base **and** the prior `current` (a base edit may clamp
 * `current.hp`/`current.heat` into the new bounds, so a lossless undo must restore
 * both — `edit_combatant_base` alone can't, since it re-clamps).
 *
 * **Replace semantics** (like `set_terrain`): the given `base` becomes the
 * combatant's base wholesale. The reducer re-clamps `current` into the new
 * `[0, maxHp]`/`[0, maxHeat]` bounds (shrinking maxHp below current hp is legal —
 * the edit lops the excess). GM-only at the permission gate — a base edit is a GM
 * gesture.
 *
 * The GM "equip a weapon mid-fight" gesture composes this with the roster
 * `equip_weapon` as a **cross-domain batch**: always
 * `[encounter.edit_combatant_base]`, plus — only when "also persist to base mech"
 * is ticked — `[roster.equip_weapon]` against the source mech. Divergence (the
 * combat-only weapon) is the intended feature.
 */
export type EditCombatantBaseCommand = {
  type: "edit_combatant_base";
  actorId: string;
  combatantId: CombatantId;
  /** The new base stat block (replace, not merge). */
  base: CombatantBase;
}

/**
 * **Reassign a combatant's controller, and optionally its side** — a GM-only
 * manual-tier command that hands a combatant to a different player slot (or back to
 * the GM), and — in the same breath, when `allegiance` is supplied — flips which
 * bucket it activates in.
 *
 * **A GM-only manual-tier command, NOT a force-tier override — because it has no
 * gameplay sibling to be the override OF.** The two-command-tiers doctrine pairs a
 * rules-enforced gameplay command with a labelled GM force twin
 * (`move_token`/`place_token`; a gameplay intent / its `gm_force` wrapper). Nothing here fits
 * that shape: **no rules-driven path ever changes a combatant's controller**, so
 * there is no gameplay command for this to override. It therefore belongs to the
 * `set_disclosure`/`set_concealed`/`edit_combatant_base` family — GM-only manual
 * commands with no gameplay twin — and the GM's authority is simply
 * `isGm(role) ⇒ true` on this identical command.
 *
 * **Both fields in one command is deliberate.** Splitting "who controls it" from
 * "which side it's on" would let a GM hand a player a unit that still activates in
 * the hostile bucket — control with no turn to use it, an incoherent state the
 * first validation script would hit. `controllerSlotId` is **mandatory** (a GM
 * always makes an explicit choice: a slot, or `null` to hand it back to the GM);
 * `allegiance` is **optional** — omitted means "leave the current side alone."
 *
 * **Two different levels of the struct.** `controllerSlotId` lives on {@link
 * Combatant} — spawn-set by the adapter, and THIS command's own field to reassign
 * afterward; `allegiance` lives on {@link CombatantBase} — likewise spawn-set, and
 * the second field this command can touch in the same breath. (Calling either
 * "frozen" would be exactly backwards here — reassigning them post-spawn is this
 * command's whole reason to exist.) This command is the one place both are written together;
 * it does NOT route the allegiance half through `edit_combatant_base` (that would
 * require reconstructing the whole base wholesale for a one-field change, and
 * would re-clamp `current` for no reason).
 *
 * **Lossless symmetric inverse**: the SAME command type carrying BOTH prior
 * values — `controllerSlotId` canonicalized to `null` when the combatant's own
 * field was `undefined` (the two are documented-equivalent "GM-owned" readings,
 * `Combatant.controllerSlotId`'s doc), and `allegiance` included in the inverse
 * **only when this command's own `allegiance` was supplied** (mirrors `set_
 * disclosure`'s `DisclosureSetStep`-style "never touched" discipline — if the
 * forward command left a field alone, its inverse leaves it alone too, rather than
 * manufacturing a redundant explicit write).
 *
 * **Shared control widens this command rather than adding a sibling**: an optional
 * `coControllerSlotIds` joins the payload instead of an
 * `add_controller`/`remove_controller` pair, because an optional field on an existing
 * command costs **no new union member** — so none of the compile-forced sites fire (no
 * `permissions.audit.ts` row — already `gm-only`; no `commandLabel.ts` case; no
 * `commandCombatantIds` case; no `dispatchClassification.exhaustive.test.ts` entry; no
 * union edit; no `packages/domain/src/index.ts` re-export). A sibling pair would have
 * hit all of them, twice.
 *
 * **Replace-the-list semantics, not add/remove.** The command carries the whole
 * intended co-list; add/remove ergonomics are a CLI-tier read-modify-write
 * (`--add-controller`/`--remove-controller`), which keeps this command's inverse
 * trivially lossless. Omitted means **leave the co-list alone** — reassigning
 * `controllerSlotId` never silently drops the co-drivers, exactly as `allegiance`
 * behaves, and the inverse carries a prior co-list only when the forward command
 * touched it.
 */
export type SetControllerCommand = {
  type: "set_controller";
  actorId: string;
  combatantId: CombatantId;
  /** The new controlling slot, or `null` to hand the combatant back to the GM. */
  controllerSlotId: string | null;
  /** The new side, or omitted to leave the combatant's current side untouched. */
  allegiance?: Side;
  /**
   * The new **complete** co-controller list (replace, not merge), or omitted to leave
   * the current co-list untouched. `[]` is the explicit "clear it" value — meaningfully
   * different from omitting the field. The reducer normalizes what it stores: deduped,
   * with the owner of record dropped if present.
   */
  coControllerSlotIds?: string[];
  /**
   * The new **complete** visibility-grant list (replace, not merge), or omitted to leave
   * the current view list untouched. `[]` is the explicit "revoke every view grant" value.
   * `decisions/0179`: visibility is its own grant, not derived from control — writing
   * {@link coControllerSlotIds} grants the ability to *drive* a unit and nothing else, and
   * this field is what grants the ability to *see* it.
   *
   * **The reducer normalizes this one differently from the co-list: deduped, with the owner
   * of record DELIBERATELY KEPT.** The owner already sees (the predicate's other branch), so
   * a redundant entry costs nothing — while dropping it would silently strip a player's view
   * the instant a later re-home moved the unit off them.
   *
   * Third optional field rather than a sibling `set_viewers` command, deliberately: a new
   * union member costs the seven compile-forced sites plus the `index.ts` re-export plus its
   * own handler, CLI builder and a second detached apply per swept combatant in the Phase B
   * slot-removal sweep; this costs six handler lines and a field-aware feed label.
   */
  visibilityGrantSlotIds?: string[];
}

// ── doors ───────────────────────────────────────────────────────────────────────

/**
 * **Toggle a door open/shut** — the GM-only, free, manual-tier command that
 * flips a door-marked object between its authored SHUT profile and a fully
 * passable/see-through OPEN state (a door is still an ordinary destructible
 * `object`; this rides only its toggle layer). `unit` names any member of the
 * door's `objectGroupId` (or the door itself, if ungrouped) — the reducer
 * resolves the whole group via `objectGroupMembers` and toggles every LIVE
 * section together in one step (a Destroyed section is skipped; destruction
 * stays per-section per RAW).
 *
 * Hard-rejected (a logged no-op, never silently ignored):
 *   - `unit` doesn't carry `objectProfile.door` — not a door;
 *   - every section in the group is Destroyed — "rubble has no door";
 *   - a no-op — every live section already matches the requested `open` state
 *     (idempotent-reject, mirroring `apply_status`'s duplicate-name reject);
 *   - shutting (`open: false`) while any OTHER placed combatant's footprint
 *     overlaps ANY live section's footprint — the one illegal overlap the
 *     movement model never permits (an open door's cell is free, so a unit may
 *     legitimately be standing in the doorway when a GM tries to shut it). The
 *     reject **names the blocked section + cell** (safe: this verb is GM-only
 *     and the GM is omniscient, so fog's never-name-a-concealed-blocker
 *     convention doesn't apply here — re-check it if a player-tier toggle ever
 *     lands).
 *
 * Effect: adds/removes the `"Open"` marker `StatusInstance` (expiry
 * `"until_removed"` — the manual-tier default; deliberately NOT `Destroyed`'s
 * `"scene"`, so a scene transition never silently slams a door shut) on every
 * live section. Its inverse is the internal {@link RestoreDoorStateCommand},
 * NOT a symmetric `set_door_state` — a symmetric re-toggle would re-run the
 * shut-occupancy gate against a state that may have moved on since the forward
 * apply (the same inverse-forgery trap `restore_pos`/`restore_combatant_base`
 * avoid).
 */
export type SetDoorStateCommand = {
  type: "set_door_state";
  actorId: string;
  /** Any member of the door's object group (or the door itself, if ungrouped). */
  unit: CombatantId;
  /** `true` to open, `false` to shut. */
  open: boolean;
}

/**
 * Restore a set of combatants' `statuses` arrays to captured snapshots
 * directly. NOT user-facing: it exists purely as the lossless inverse of
 * `set_door_state`, which gates on group-liveness and shut-occupancy — a
 * symmetric re-toggle could fail, or diverge from what actually happened, if
 * state moved on between the forward apply and the undo. Captures every
 * touched section's whole prior `statuses` array (not a delta), so the exact
 * `"Open"` instance (or its absence) round-trips verbatim — the same
 * lossless-snapshot discipline as `restore_stand`/`restore_combatant_base`.
 * Unvalidated (it only ever replays a state the encounter was already in); its
 * own inverse is another `restore_door_state` capturing the pre-restore
 * statuses, so redo round-trips too.
 */
export type RestoreDoorStateCommand = {
  type: "restore_door_state";
  actorId: string;
  /** Every touched combatant's whole prior `statuses` array, keyed by id. */
  statuses: Record<CombatantId, StatusInstance[]>;
}

// ── tactical placement / movement ───────────────────────────────────────────────

/**
 * Move (or first-place) a combatant's token to an anchor cell `to` on the map —
 * the **manual-movement** intent, orthogonal to attack resolution. The
 * reducer validates the move is *legal* before applying it (footprint-aware,
 * server-authoritative): every cell the Size footprint covers at `to` must be on
 * the map (within `mapRadius`) and unoccupied by another combatant, and `to` must
 * be reachable from the current anchor within the combatant's Speed budget
 * (`base.speed`). A combatant with `pos == null` is *placed* (first deployment) —
 * placement is exempt from the speed budget (you set up the board off-clock) but
 * still footprint-validated.
 *
 * Its inverse is the move back to the prior anchor (`restore_pos` carries the
 * captured prior `pos`, which may be `null` so undo of a first-placement
 * round-trips the unplaced state — a plain `move_token` back can't express
 * `null`, hence the internal inverse-only command below).
 */
export type MoveTokenCommand = {
  type: "move_token";
  actorId: string;
  combatantId: CombatantId;
  /** Destination anchor cell. */
  to: Cell;
  /**
   * The chosen route, as anchor cells from the mover's cell to `to` (`landing-zone-full-automation`
   * Q1). The reducer checks each step and charges the path's own cost; absent, the move takes the
   * engine's route ({@link "./movement".defaultRouteContext}). On the command, so undo and replay
   * walk the same route.
   */
  path?: Cell[];
}

/**
 * **The GM override's walk** (`decisions/0209`, `gm-override-mode` 2.4): a forced move. It walks
 * `path` (from the mover's cell, every step adjacent and passable, ending on a cell the mover can
 * stop on — the same structural checks `move_token` makes) with none of `move_token`'s walls: no
 * turn, budget, status, engagement-stop, Brace, Mesmer, tether, held-action or heading check. On
 * the mover's own turn it spends the path's cost from the move budget, floored at 0; off its turn
 * it spends nothing. Minted only by the move referee's forced door, inside the same checkpoint
 * gather and post-move hook chain a `move_token` runs, so Overwatch, mines, dangerous terrain and
 * Trample fire. GM-only.
 */
export type WalkTokenCommand = {
  type: "walk_token";
  actorId: string;
  combatantId: CombatantId;
  /** The anchor cells walked, from the mover's cell to the destination (the last cell). */
  path: Cell[];
}

/**
 * **Authoring placement** — drop a combatant's token on any cell its footprint
 * *fits*, ignoring the speed budget and pathing that bound a tactical
 * {@link MoveTokenCommand}. This is the **edit-mode** counterpart to `move_token`:
 * COMBAT.app's EDIT mode dispatches `place_token`; PLAY mode
 * dispatches `move_token`. The mode is local GM view-state and never reaches the
 * reducer — the *command* carries the authoring intent, so the bypass is a reified,
 * logged, undoable action, not an ambient reducer branch.
 *
 * It keeps the **structural** invariants `move_token` enforces (the destination
 * must match the encounter's grid, and every cell the Size footprint covers must be
 * on-map and unoccupied by another token) and drops only the **tactical** tier
 * (Speed-budget reachability + an unblocked path). "Anywhere it fits" is exactly
 * footprint-fit minus reachability. Accepts any source `pos` — placed or unplaced —
 * so it both first-places and freely repositions (the GM building the board);
 * `move_token` retains its own first-placement branch for the player/play path.
 *
 * **GM-only** at the permission gate (it is not in `canIssueEncounter`'s player-
 * allowed cases — same wall as `edit_combatant_base`): free repositioning is a GM
 * authoring power, distinct from a player placing/moving its own token within the
 * rules. Its inverse is `restore_pos` carrying the captured prior `pos` (which may
 * be `null`), identical to `move_token`'s.
 */
export type PlaceTokenCommand = {
  type: "place_token";
  actorId: string;
  combatantId: CombatantId;
  /** Destination anchor cell. Applied if the footprint fits; no budget/path check. */
  to: Cell;
}

/**
 * **Teleport** (RAW Core p.63 TELEPORTATION) — the
 * **third movement peer** to {@link MoveTokenCommand}/{@link PlaceTokenCommand}, NOT a
 * `mode` flag on either (the two-command-tier doctrine forbids that shape).
 * An instant move to a **free** space within the combatant's
 * frozen `base.teleport.range` — ignores obstructions/engagement/reactions and needs no
 * LoS (RAW: "can attempt to teleport to spaces they can't see"), but fails outright if the
 * destination is occupied.
 *
 * **Rules-following tier**, hard-enforced like {@link MoveTokenCommand}/{@link
 * BoostCommand}: legal only for the acting unit ({@link mayPlayMove}'s activation half),
 * barred by {@link voluntaryMoveBar} (Immobilized/Stunned/Shut Down/Down and Out — RAW:
 * "still counts as movement and so is affected by conditions like IMMOBILIZED"), rejected
 * outright for a combatant with no `base.teleport` capability at all (capabilities over
 * kinds — the wall is a frozen spawn capability, never a caller-supplied
 * range), rejected when the destination's footprint-to-footprint distance ({@link
 * "@lancer-vtt/space".World.regionDistance}) exceeds that frozen range, and rejected when
 * the destination isn't free ({@link "@lancer-vtt/space".footprintEndpointFits} — the same
 * `blocked ∪ noStop` endpoint gate `move_token`'s first-placement branch and `place_token`
 * share; no A*, so no obstruction/engagement pass-through to validate). Never legal for an
 * unplaced combatant (`pos == null`) — teleport moves an already-deployed unit; deploying
 * one is `move_token`/`place_token`'s job.
 *
 * **Budget — a flat 1 space, always** (RAW p.63: "counts as moving 1 space, no matter how
 * far they travel"), charged from {@link moveBudgetFor}'s remaining pool regardless of the
 * distance actually travelled — rejected when that pool is empty. Boost-compatible by
 * construction (Boost tops up the same pool this spends 1 of).
 *
 * Reuses `move_token`'s exact inverse shape: {@link RestorePosCommand} carrying the
 * captured prior `pos` (never `null` here — see above) plus the whole prior {@link
 * ActivationState} when the teleport consumed budget, so undo restores both position and
 * the spent move point.
 *
 * **`"Start/end on a normally-movable surface"` (RAW p.63) is not modeled** — moot in this
 * 2D-degenerate engine (every cell is a normal surface; there is no mid-air).
 */
export type TeleportTokenCommand = {
  type: "teleport_token";
  actorId: string;
  combatantId: CombatantId;
  /** Destination anchor cell. */
  to: Cell;
}

/**
 * **Stand up from Prone** (RAW Core p.77) — a rules-following reducer command,
 * hard-enforced like {@link MoveTokenCommand}/{@link BoostCommand}, NOT a force-apply
 * override. Legal only for the acting unit, only while it carries {@link PRONE_STATUS
 * "Prone"}, only while it is NOT Immobilized (RAW-explicit: "unless they're IMMOBILIZED")
 * and not barred by the Stunned/Shut Down/Down and Out arm `voluntaryMoveBar` also checks,
 * and — the deliberately strict fork — only while the standard move is **unspent**
 * (`turn.budget.move === base.speed`; a carrier that already crawled this turn is rejected,
 * not softened).
 *
 * **Effect:** removes the exact Prone {@link StatusInstance} and zeroes `turn.budget.move`
 * ("spend the standard move" maps onto zeroing the pool because the pool at stand-time is
 * always `<= base.speed` — Boost is impossible while Prone via `isSlowed()`). **Never
 * touches `pos`** — standing up is not a movement (RAW: "doesn't trigger OVERWATCH or other
 * effects"), and because `pos` is untouched, the `move_token`-keyed
 * `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` chain (`backend/src/encounterRoom.ts`) can never fire for a
 * `stand_up` — by construction, not a suppression. Costs **no** Quick/Full action (it
 * replaces the standard move, not an action) — `turn.budget.actions` is untouched, so a
 * subsequent Boost still grants a fresh Speed (the RAW stand-then-Boost line).
 *
 * Its inverse is the internal {@link RestoreStandCommand}, capturing the combatant's whole
 * prior `statuses` array (the exact removed instance, verbatim) and the whole prior
 * {@link ActivationState} (the exact prior `turn.budget.move`) — never reconstructed via
 * `apply_status`, which would forge a fresh expiry and drop `source`/`cause`/`partner` (the
 * inverse-forgery trap).
 */
export type StandUpCommand = {
  type: "stand_up";
  actorId: string;
  combatantId: CombatantId;
}

// ── terrain ──────────────────────────────────────────────────────────────────────

/**
 * Paint (replace) a cell's terrain tile — the whole-cell obstacle authoring
 * command. Replace-semantics: the given `terrain` cell (a catalogue tile id, or a
 * `"custom"` cell carrying its own properties) becomes the cell's terrain wholesale.
 * Painting `open-ground`, or a custom cell whose properties normalize to nothing,
 * clears the cell. The reducer rejects an unknown tile id (and a flag-shaped cell)
 * and its inverse is a symmetric `set_terrain` restoring the cell's prior tile. The
 * resolved `blocksMovement`/`moveCost` fold into the *same* `move_token` validation
 * seam token occupancy uses; `blocksSight` feeds LoS (`decisions/0185`).
 */
export type SetTerrainCommand = {
  type: "set_terrain";
  actorId: string;
  /** The cell being painted. */
  cell: Cell;
  /** The cell's new tile (replace, not merge). `{ tile: "open-ground" }` clears the cell. */
  terrain: TerrainCell;
}

/**
 * Set (replace) the flags on the **edge** between two adjacent cells — the thin-
 * wall authoring command. The edge is
 * named by the unordered pair `{a, b}` (the reducer canonicalizes via `edgeKey`,
 * so `(a,b)` and `(b,a)` address the same wall). Replace-semantics like
 * `set_terrain`: the given `edge` flags become the edge's flags wholesale (`{}`
 * clears the wall). The reducer normalizes/sparsifies and its inverse restores the
 * prior flags symmetrically. `a` and `b` must be adjacent (distance 1) — the
 * reducer rejects otherwise (an "edge" between non-neighbors is meaningless).
 * Movement-blocking folds into the same `enterCost(to, from)` seam; sight-blocking
 * feeds edge-aware LoS.
 */
export type SetEdgeCommand = {
  type: "set_edge";
  actorId: string;
  /** One endpoint cell of the edge. */
  a: Cell;
  /** The adjacent endpoint cell. Must be a neighbor of `a`. */
  b: Cell;
  /** The edge's new flags (replace, not merge). `{}` clears the wall. */
  edge: EdgeTerrain;
}

/**
 * **Replace the whole map** — terrain + edges + map radius — in one undoable step
 * (terrain-editor's preset-load command). Loading a saved map preset, or clearing
 * the field, is naturally *whole-map* replace-semantics, not N per-cell edits: the
 * inverse captures the **prior whole map** (terrain + edges + radius) so a load
 * undoes in a single step rather than N `set_terrain`/`set_edge` undos. Replace,
 * not merge — the given maps become the encounter's maps wholesale (pass empty maps
 * to clear the field). The reducer normalizes each cell/edge through the same
 * `setCellTerrain`/`setEdgeTerrain` sparsifiers `set_terrain`/`set_edge` use, so a
 * round-trip is sparse-stable; its inverse is a symmetric `apply_terrain_map`
 * carrying the captured prior maps. `mapRadius` must be `>= 0` (the reducer rejects
 * otherwise). Combatants/turn/order are untouched — this is the *terrain* layer
 * only (a preset is reusable across encounters precisely because it carries no
 * combatants).
 */
export type ApplyTerrainMapCommand = {
  type: "apply_terrain_map";
  actorId: string;
  /** The cells' new tiles (replace, not merge). Empty clears all terrain. The reducer rejects an unknown or flag-shaped cell. */
  terrain: TerrainMap;
  /** The edges' new wall flags (replace, not merge). Empty clears all walls. */
  edges: EdgeMap;
  /** The map's new bound radius (hex-disk around the origin). Must be `>= 0`. */
  mapRadius: number;
}

// ── rooms (a purely-visual primitive) ────────────────────────────────────────────

/**
 * Set (replace) a {@link Room} by id — the room authoring + rename command.
 * Replace-semantics like `set_terrain`: the given `room`
 * (id + name + rects) becomes the encounter's room at `room.id` wholesale. This one
 * command covers **create** (an id not present), **union/extend** (re-set an existing id
 * with an extra rect appended — the start-cell-union gesture builds the new rect list at
 * the call site), and **rename** (re-set with a new name, same rects). Its inverse is
 * **symmetric**: a prior room at that id existed → `set_room` restoring it; it was new →
 * `remove_room` (a round-trip-exact pair). Rooms are **purely visual** — the reducer
 * stores the blob opaquely and never reads its rects' coords or branches on grid mode.
 */
export type SetRoomCommand = {
  type: "set_room";
  actorId: string;
  /** The room (id + name + rects) to store wholesale. */
  room: Room;
}

/**
 * Remove a {@link Room} by id. Rejected if no room with
 * that id exists (a sanity check, like `remove_combatant`). Its inverse is a `set_room`
 * re-adding the captured room (round-trip exact). Purely visual — no mechanical fallout.
 */
export type RemoveRoomCommand = {
  type: "remove_room";
  actorId: string;
  roomId: RoomId;
}

// ── annotations (the one player-writable map primitive) ──────────────────────────

/**
 * Create a new {@link Annotation}.
 * Unlike `set_room`, creation is a **distinct** verb from recolor/replace
 * (`set_annotation`) — the two need different gate shapes (`add_annotation` checks
 * the NEW annotation's own `authorSlotId`; `set_annotation` checks the EXISTING
 * one's), so folding them into one replace-semantics command would blur the wall.
 * Rejected if `annotation.id` already exists (use `set_annotation` to replace) or
 * `annotation.points.length` exceeds {@link MAX_ANNOTATION_POINTS} — the reducer's
 * only two checks (structural + the point cap; it never reads point *values*).
 * Its inverse is `remove_annotation` (round-trip exact — add↔remove).
 */
export type AddAnnotationCommand = {
  type: "add_annotation";
  actorId: string;
  annotation: Annotation;
}

/**
 * Remove an {@link Annotation} by id. Rejected if no annotation with that id
 * exists (a sanity check, like `remove_room`). Its inverse is `add_annotation`
 * re-adding the captured annotation (round-trip exact — remove↔add).
 */
export type RemoveAnnotationCommand = {
  type: "remove_annotation";
  actorId: string;
  annotationId: AnnotationId;
}

/**
 * Replace an **existing** {@link Annotation} wholesale (recolor, or a points
 * rewrite) — replace-semantics like `set_room`, but restricted to an id that
 * already exists (rejected otherwise; use `add_annotation` to create). Kept a
 * distinct verb from `add_annotation` so the gate can check the PRIOR
 * annotation's `authorSlotId` (a player may only touch its own stroke) without
 * having to disambiguate "is this id new or existing" itself. Also enforces the
 * point cap ({@link MAX_ANNOTATION_POINTS}). Its inverse is a symmetric
 * `set_annotation` restoring the prior annotation (set↔set-prior).
 */
export type SetAnnotationCommand = {
  type: "set_annotation";
  actorId: string;
  annotation: Annotation;
}

// ── display order (override tier) ──────────────────────────────────────────────────

/**
 * Replace the whole **display order** with a new sequence of combatant ids (override
 * tier, alongside `set_activation`). The new order must be a permutation of exactly the
 * current combatant ids (no missing, no extra, no dupes) — the reducer rejects otherwise.
 * `order` is not indexed by a turn pointer, so reordering only changes how the roster is
 * *listed*; it never changes whose turn it is (the activation machine derives that from
 * sides + the acted set).
 *
 * `set_initiative` (moving one combatant to a position) is expressible as an
 * `order_combatants` with the rearranged list — the CLI/UI build that list — so
 * one command covers both; no separate `set_initiative` variant is needed.
 */
export type OrderCombatantsCommand = {
  type: "order_combatants";
  actorId: string;
  order: CombatantId[];
}

/**
 * **End the current round** (Tier-1 gameplay). **Hard-enforced:**
 * legal only when nobody is mid-turn (`activating == null`) **and** the round is complete
 * (no able un-acted units remain — {@link ../activation roundComplete}); rejected as a
 * logged no-op otherwise (a GM cutting a round short uses the `set_activation` override).
 * Effect: clear the `activated` set, open the new round on the side that did *not* act
 * last ({@link ../activation openingSide}), `round++`, and refill the per-round
 * reaction ledger. Its inverse is `set_activation`, restoring the prior activation +
 * round + budget wholesale (the clear / side flip / refill are lossy).
 *
 * **`controlDelta` — Control's per-round score, embedded roll-free-apply.**
 * Optional: present only when the
 * issuer computed one (a Control sitrep is live). The reducer applies it VERBATIM onto
 * `sitrepProgress.scores` (`scores[side] += controlDelta[side]`) — it never calls
 * `controlOf`/`controlScoreDelta` itself; that computation happens rules-side, on the
 * PRE-end-of-round state, before this command is built (`@lancer-vtt/rules`'s
 * `controlScoreDelta`). A no-`sitrepProgress` or non-Control encounter's `end_round`
 * ignores this field entirely even if somehow present (guarded in the reducer, not here).
 */
export type EndRoundCommand = {
  type: "end_round";
  actorId: string;
  controlDelta?: Record<Side, number>;
}

/**
 * **Activate a unit — start its turn** (Tier-1 gameplay; the first of the two-phase
 * turn). **Hard-enforced:** legal only when nobody is mid-turn (`activating == null`)
 * **and** `combatantId` is alive **and** un-acted **and** on the current `activeSide`
 * (strict alternation — an off-side activation is rejected). Effect: set
 * `activating = combatantId` and refill that unit's action budget
 * (`resetBudgetForActor`). It does **not** flip the side or add to `activated` (that is
 * `end_turn`'s job). GM free choice survives *within* the active side; cross-*side* fiat
 * is recoverable only via `set_activation`.
 *
 * Inverse is `set_activation`, restoring the prior activation + round + budget wholesale
 * (the budget refill is lossy).
 */
export type ActivateUnitCommand = {
  type: "activate_unit";
  actorId: string;
  combatantId: CombatantId;
  /**
   * The client's **leading** activation in front of a command-channel action (Boost, Prepare),
   * sent by `withLeadingActivation` as the first of two commands. The room merges this
   * activation's undo entry with the next command's, so the gesture is one undo step
   * (`EncounterRoom.mergeFoldLead`). The reducer ignores it; an explicit START TURN never sets it.
   */
  foldLead?: true;
}

/**
 * **End a unit's turn** (Tier-1 gameplay; the second of the two-phase
 * turn). **Hard-enforced:** legal only when `combatantId` is exactly the unit currently
 * mid-turn (`activating == combatantId`); rejected otherwise. Effect: add the unit to
 * `activated`, clear `activating`, and flip `activeSide` to the other side — unless that
 * side has no able un-acted units left (the uneven-side consecutive case), in which case
 * the active side stays put. Does not touch the action budget (the next `activate_unit`
 * refills). Its inverse is `set_activation`, restoring the prior activation wholesale (the
 * side flip is lossy).
 */
export type EndTurnCommand = {
  type: "end_turn";
  actorId: string;
  combatantId: CombatantId;
}

/**
 * **Stamp a combatant into `activation.activated` for the current round directly** — without it
 * having taken a turn (the double-activation guard). Dismount/Eject
 * (taken on the mech's turn) stamp the freshly-spawned pilot so it can't ALSO take a fresh turn
 * this same round (a same-round double activation for the pair — the real exploit);
 * Mount stamps the mech as it clears Unpiloted, for the same reason in reverse. System-issued —
 * the room folds it alongside the bridge-action resolution, never a player's direct command.
 *
 * **Idempotent** (unlike `apply_status`'s duplicate-name hard reject): stamping an ALREADY-
 * activated combatant (the common Mount case — the mech's own `end_turn`, back when it
 * dismounted, already added it, and `activated` doesn't clear until `end_round`) is a clean
 * no-op, not an error — its own inverse is itself (re-stamping an idempotent no-op is still a
 * no-op), so undo/redo of a no-op stamp round-trips trivially. A genuine first stamp inverts to
 * {@link UnstampActivatedCommand}.
 */
export type StampActivatedCommand = {
  type: "stamp_activated";
  actorId: string;
  combatantId: CombatantId;
}

/**
 * Remove a combatant from `activation.activated` directly — NOT user-facing: it exists purely
 * as the lossless inverse of a genuine (non-no-op) {@link StampActivatedCommand}. Its own inverse
 * is a `stamp_activated` back onto the same id (a driver constructs this only as an inverse).
 */
export type UnstampActivatedCommand = {
  type: "unstamp_activated";
  actorId: string;
  combatantId: CombatantId;
}

// ── Internal inverse-only commands ───────────────────────────────────────────────
//
// Like the roster's `restore_*`: NOT user-facing, exist purely as the lossless
// inverse of a destructive command. `restore_combatant` carries the captured raw
// combatant + its order index so undo of a `remove_combatant` round-trips exactly
// (re-adding via `add_combatant` would lose the combatant's original turn-order
// position). A driver constructs it only as an inverse, and the encounter room refuses
// one sent over the wire. This banner is not the membership list (`set_activation`,
// below, is dual-use and public; four inverses live beside their forward twins):
// `inverseOnly.ts` is.

/** Splice a captured combatant back in at a captured order index. Inverse of `remove_combatant`. */
export type RestoreCombatantCommand = {
  type: "restore_combatant";
  actorId: string;
  combatant: Combatant;
  /** The index in `order` the combatant occupied before removal. */
  orderIndex: number;
}

/**
 * Set a combatant's anchor `pos` directly to a captured value (which may be
 * `null`). NOT user-facing: it exists purely as the lossless inverse of
 * `move_token`, which cannot express a move back to the *unplaced* (`null`)
 * state. A `move_token`'s inverse restoring a prior placed cell could be another
 * `move_token`, but restoring `pos: null` (undo of a first placement) cannot — so
 * the inverse is always a `restore_pos` for uniformity. It is **unvalidated**
 * (no footprint/budget check): it only ever replays a state the encounter was
 * already in, so it must round-trip exactly even past an intervening edit that
 * would now fail forward validation (the same discipline as `restore_combatant`).
 * Its own inverse is a `restore_pos` back to the pre-restore `pos`.
 *
 * **Optionally restores the activation too**: a budget-consuming `move_token` is lossy in *two*
 * dimensions — it both moves the token and decrements the acting unit's per-turn move
 * points (which now live inside `activation.turn`) — so its inverse captures the prior
 * whole {@link ../types ActivationState} here. When `activation` is set, the restore
 * reinstates `pos` **and** the activation together (a partial move round-trips both);
 * when it's absent (a first-placement deploy, a no-op move), only `pos` is touched.
 */
export type RestorePosCommand = {
  type: "restore_pos";
  actorId: string;
  combatantId: CombatantId;
  pos: Cell | null;
  /**
   * The whole {@link ../types ActivationState} to restore alongside `pos` — a budget-consuming
   * `move_token` is lossy in *two* dimensions (it moves the token AND decrements the acting
   * unit's per-turn `move` points, which now live inside `activation.turn`), so its inverse
   * captures the prior activation wholesale. Set wholesale (the same lossless-snapshot
   * discipline as `set_activation`); omitted for a budget-exempt deploy / no-op (only `pos`).
   */
  activation?: ActivationState;
}

/**
 * Restore a combatant's `statuses` **and** the whole {@link ../types ActivationState} to
 * captured snapshots directly. NOT user-facing: it exists purely as the lossless inverse of
 * {@link StandUpCommand} — **and, applied again, its own inverse**: a REDO of a `stand_up`
 * is expressed as *this same command* jumping forward to the post-stand snapshot, never a
 * re-validated `stand_up` (the `restore_pos` discipline — an internal restore always
 * replays a state the encounter was already in, even past an intervening edit that would
 * now fail forward validation, rather than risk silently discarding a legitimate redo
 * because some unrelated status changed in between).
 *
 * Captures the combatant's whole `statuses` array (not a delta), so the exact removed
 * Prone {@link ../types StatusInstance} — `expiry`/`source`/`partner`/`cause` verbatim —
 * round-trips losslessly; reconstructing it via `apply_status` would forge a fresh expiry
 * and drop `source`/`cause`/`partner` (the inverse-forgery trap). The whole activation is
 * captured the same lossless-wholesale way `restore_pos`/`restore_budget` do, so the exact
 * prior `turn.budget.move` round-trips too. Unvalidated, like every internal `restore_*`.
 */
export type RestoreStandCommand = {
  type: "restore_stand";
  actorId: string;
  combatantId: CombatantId;
  /** The combatant's full `statuses` array to restore, verbatim. */
  statuses: StatusInstance[];
  /** The whole activation to restore (captures `turn.budget.move` exactly). */
  activation: ActivationState;
}

/**
 * Restore a combatant's `base` **and** `current` to captured values directly. NOT
 * user-facing: it exists purely as the lossless inverse of `edit_combatant_base`,
 * which re-clamps `current` and so can't itself restore a `current` value the edit
 * clamped away. Captures both blocks so undo/redo of a base edit round-trips
 * exactly (the same lossless-capture discipline as `restore_combatant`/`restore_pos`).
 * Unvalidated (it only ever replays a state the encounter was already in); its own
 * inverse is another `restore_combatant_base` back to the pre-restore base+current.
 */
export type RestoreCombatantBaseCommand = {
  type: "restore_combatant_base";
  actorId: string;
  combatantId: CombatantId;
  base: CombatantBase;
  current: CombatantCurrent;
}

/**
 * **Set the whole activation state — the GM override AND the lossless inverse**
 * (the Tier-2 force/override primitive). Sets the entire
 * {@link ../types ActivationState} wholesale — `round`, `activeSide`, `activated`,
 * `reactionSlot`, `reactionUses`, **and** the discriminated {@link ../types Turn} (incl.
 * the in-band per-turn budget) — bypassing all Tier-1 legality. Because the whole union
 * travels in one field, a single `set_activation` losslessly restores any prior activation.
 * It is **dual-use**:
 *   1. the **GM edit-mode escape hatch** — the *sole* override for v1 (named
 *      conveniences like `force_end_round` are deferred until a GM edit-mode UI wants
 *      them); and
 *   2. the **lossless inverse** of every Tier-1 gameplay command (`activate` /
 *      `endTurn` / `endRound`), whose effects (side flip, acted-set mutation, round open,
 *      round bump, reaction-slot/named-cap refresh, budget reset) are lossy and so can
 *      only be undone by restoring the exact prior `ActivationState`.
 *
 * Its own inverse is another `set_activation` back to the pre-apply value, so undo/redo
 * round-trips exactly. (`round` and `budget` are not separate fields — both live inside
 * `activation`.)
 *
 * **`sitrepProgress` — optionally restores Control's score alongside activation**:
 * `end_round`'s inverse is `set_activation`, and `end_round`
 * is the one Tier-1 command that mutates `sitrepProgress` (embedding `controlDelta`
 * roll-free-apply). So `set_activation`'s own inverse-building carries the CAPTURED prior
 * `sitrepProgress` here too, wholesale, the same lossless-snapshot discipline as
 * `activation`. **Omitted (`undefined`) means "leave `sitrepProgress` untouched"** — every
 * other Tier-1 command's `set_activation` inverse (activate/end-turn/etc.) never touched
 * `sitrepProgress`, so it must not restore/clobber it either; only an `end_round`-sourced
 * (or another `sitrepProgress`-carrying) inverse sets this field.
 */
export type SetActivationCommand = {
  type: "set_activation";
  actorId: string;
  /** The exact, whole activation state to set (round + active side + acted set + both reaction ledgers + turn). */
  activation: ActivationState;
  /** The exact whole `sitrepProgress` to restore, or `undefined` to leave it untouched. */
  sitrepProgress?: SitrepProgress;
}

/**
 * Spend an action-economy cost: decrement the active combatant's
 * action **points** (a Quick action = 1, a Full action = 2 — `points`), and/or mark a
 * combatant's **reaction** for this window (`reactionBy` — the reactor: spends its
 * global {@link ../types ActivationState.reactionSlot} and records a use onto the
 * `reactionName` {@link ../types ActivationState.reactionUses} named cap, `"overwatch"` by default). This is the
 * logged, undoable state change a resolution intent's enforcement folds *alongside*
 * the resolution (the room applies it in the same batch as the `apply_resolved`, so undo
 * reverses both). **The reducer enforces nothing** — it only decrements (the wall is the
 * room's pre-`resolve` gate, which reads the budget and rejects before any dice are
 * drawn); the reducer stays a pure decrement so replay is total. Floors at 0 on replay.
 * Its inverse is `restore_budget` (captures the prior whole budget — a decrement past 0
 * would be lossy, so the inverse restores wholesale).
 */
export type SpendActionCommand = {
  type: "spend_action";
  actorId: string;
  /** Action points to spend off the active actor's budget (Quick=1, Full=2; 0 for none). */
  points: number;
  /** A combatant whose reaction to consume (Overwatch's reactor); omit for none. */
  reactionBy?: CombatantId;
  /**
   * The named cap `reactionBy`'s use records onto. Omitted ⇒ `"overwatch"`, the only
   * reaction attack before Covering Fire's shot (`"covering_fire"`, `t_heavy_gunner:1`), which
   * is its own 1/round reaction.
   */
  reactionName?: string;
  /**
   * The once-per-turn RAW action id this spend records onto `turnBudget.actionUses` —
   * set by the room via
   * `actionIdForIntent`, e.g. `"skirmish"`/`"ram"`/`"barrage"`/`"stabilize"`/`"quick_tech"`/
   * `"full_tech"`. Omitted for a reaction (Overwatch; reactions are gated by their own two
   * ledgers, not this turn-scoped one) or a Barrage **continuation** (the same logical use
   * as its opener — recorded once, on the opener only). Boost and Overcharge record their
   * own fixed id inline in their own reducer cases (`boost`/`grant_overcharge`), not
   * through this command.
   */
  actionId?: string;
  /**
   * The composite granted-action id this spend records onto the **protocol-safe** sibling
   * ledger, `turnBudget.protocolUses` — set by the room instead of (never alongside) `actionId` when the
   * activating action is Protocol-activation: a granted Protocol's own `1/turn` cap must
   * NEVER ledger into `actionUses` (it would dirty the turn-virgin window Ordnance/Protocol
   * timing depend on), so it rides this separate field/ledger instead. Omitted for every
   * non-Protocol spend (the common case).
   */
  protocolActionId?: string;
}

/**
 * **Spend a combatant's reaction** — the dedicated reaction-spender. Decrements the global
 * reaction slot (`activation.reactionSlot[combatantId]`, lazy-defaulting to
 * `REACTION_SLOT_ALLOWANCE`, floored at 0) AND records a use onto the named-cap
 * (`activation.reactionUses[combatantId]`) for **a combatant
 * that is NOT the acting actor** — Brace's defender spends a reaction *out of turn*, as a
 * side effect of the attacker's attack. Distinct from {@link
 * SpendActionCommand}'s `reactionBy` (which spends a reactor's reaction *alongside its own
 * action-point cost*, the Overwatch shape where the reactor IS acting): here the spender
 * touches no action points and isn't the actor, so a dedicated command keeps the defender's
 * reaction economy cleanly separate from the attacker's `spend_action`.
 *
 * The room folds it as a **sibling in the attacker's resolution batch**
 * (`batch[apply_resolved, spend_action, spend_reaction]`) so **undoing the attack refunds the
 * Brace**. Like `spend_action` the reducer ENFORCES NOTHING — it only decrements + floors at
 * 0 (the eligibility wall is the resolver's reaction registry, which reads the ledger before
 * offering Brace); its inverse is {@link RestoreBudgetCommand} capturing the whole prior
 * activation (a floor-at-0 decrement is lossy, so the inverse restores wholesale).
 *
 * **`name` — the named-cap key**: omitted → `"brace"`. An authored reaction with its OWN
 * 1/round cap (Intercede/Aegis-class) passes its own name so its use is tracked distinctly
 * from Brace's — the ledger (`Record<CombatantId, Record<string, number>>`) supports any
 * string key.
 */
export type SpendReactionCommand = {
  type: "spend_reaction";
  actorId: string;
  /** The combatant whose reaction to consume (Brace's defender). */
  combatantId: CombatantId;
  /** The named-cap key this use records onto `activation.reactionUses`. Omitted → `"brace"`. */
  name?: string;
}

/**
 * **Record a movement-reaction decline** — the watcher `watcherId` declined the
 * `consumerId` offer (Overwatch, or an authored move reaction) against `moverId`, and that
 * "no" holds for the rest of `moverId`'s turn (`projects/overwatch-mid-move.md` Q2 = (ii)).
 * Appends one {@link ../types MoveReactionDecline} to `activation.moveReactionDeclines`
 * (deduped); `end_turn` for the mover drops it, `end_round` clears the rest.
 *
 * **System-issued**, like {@link SpendReactionCommand}: `@lancer-vtt/rules`' `refereeMove`
 * folds it into a move's plan when the re-submitted `request_move` carries a recorded
 * "decline" answer, whether the watcher's own slot or the GM backstop answered, and whether or
 * not the move then halts on a later watcher. The reducer enforces nothing. It is **not a
 * reaction spend**: `reactionSlot`/`reactionUses` are untouched, so a watcher who declined can
 * still fire manual Overwatch. Its inverse is {@link RestoreBudgetCommand} carrying the whole
 * prior activation.
 */
export type RecordMoveReactionDeclineCommand = {
  type: "record_move_reaction_decline";
  actorId: string;
  /** The deciding watcher (Overwatch) or caster (authored move reaction). */
  watcherId: CombatantId;
  /** The combatant whose movement the watcher declined to react to. */
  moverId: CombatantId;
  /** The movement-checkpoint consumer the declined offer came from. */
  consumerId: string;
};

/**
 * **Hold or release a movement split by Covering Fire** — sets `activation.splitMove` to `split`,
 * or clears it when `split` is absent (see {@link ../types SplitMove}).
 *
 * **System-issued**, like {@link RecordMoveReactionDeclineCommand}: `@lancer-vtt/rules`'
 * `refereeMove` puts it at the end of the first half's plan (the shooter picked a cell on the path)
 * and at the end of the remainder's. The reducer enforces nothing. Its inverse is
 * {@link RestoreBudgetCommand} carrying the whole prior activation.
 */
export type SetSplitMoveCommand = {
  type: "set_split_move";
  actorId: string;
  split?: SplitMove;
};

/**
 * Restore the whole {@link ../types ActivationState} to a captured value directly. NOT
 * user-facing: the lossless inverse of
 * `spend_action`/`boost` (which decrement the acting unit's per-turn `actions`/`move` —
 * inside `activation.turn` — and/or a per-round reaction, all floored at 0, so the forward
 * step can't itself restore an arbitrary prior). Captures the entire activation so undo/redo
 * of a spend/boost round-trips exactly (the same lossless-snapshot discipline as
 * `set_activation`). Its own inverse is another `restore_budget` back to the pre-restore value.
 */
export type RestoreBudgetCommand = {
  type: "restore_budget";
  actorId: string;
  activation: ActivationState;
}

/**
 * **Boost** (RAW Core p. 73) — a Quick action that grants the
 * active unit **+Speed** of move budget on top of its standard move. Unlike the system-issued
 * {@link SpendActionCommand} (a pure room-folded decrement the reducer never gates), Boost is
 * a **user-facing gameplay command** and so enforces in the reducer like {@link
 * MoveTokenCommand}: it is **hard-rejected** (a logged no-op) unless `combatantId` is the
 * **active actor** the per-turn budget is bound to (`turnBudget.actor` — the move budget only
 * exists for the unit mid-turn), a Quick action remains (≥1 action point), **and Boost has not
 * already been used this turn** (`canUseAction`, allowance from `base.actionAllowances.boost`
 * else the RAW default of 1 — a unit may **not** Boost twice a turn, mirroring every other
 * gated RAW action). On apply it charges the action economy (−1 action point, the
 * same `turnBudget.actions` field `spend_action` rides — no parallel counter), tops
 * `turnBudget.move` up by the unit's `base.speed`, **and** records the use onto
 * `turnBudget.actionUses.boost`. Its inverse is {@link RestoreBudgetCommand} carrying the whole
 * prior budget, so undo restores the spent action point, the granted move, **and** the ledger
 * entry together (the same lossless whole-budget capture `move_token`'s `restore_pos {budget}`
 * uses).
 */
export type BoostCommand = {
  type: "boost";
  actorId: string;
  /** The unit taking Boost — must be the active actor (`turnBudget.actor`); else a clean reject. */
  combatantId: CombatantId;
  /**
   * Recorded **choices** for a `requiresOptIn` rider on Boost's `on_action_taken` fire —
   * keyed `"optIn:" + name`, valued the literal string `"true"` for an accepted checkbox
   * (same raw-map shape as `RequestAttack.choices`, `shared/src/index.ts`). The reducer never
   * reads this field itself (Boost self-enforces its own legality here) — it rides through
   * `driveBoost` → `fireActionTakenInto` → `resolveActionTakenTrigger` → `fireTrigger`'s
   * `ctx.choices` in `packages/rules`, so a `requiresOptIn` clause on an `on:"action"` carrier
   * matched to `actionId:"boost"` can be answered. Absent / empty → every such clause declines
   * (the fail-closed default).
   */
  choices?: Record<string, string>;
}

/**
 * **Open the mid-attack lock** — the small reducer
 * command the room folds into an attack-opener batch (`batch[apply_resolved, spend_action, open_attack]`)
 * to record that a sequential attack action (a Barrage, or a Skirmish whose primary's mount carries an
 * eligible Auxiliary) is now in progress and which weapon fired. It **appends `weapon`** to the acting
 * actor's {@link ../types AttackLock} (creating the lock if absent, stamping `action`), so every shot —
 * opener, Barrage continuation, or Skirmish rider — records through the same command without
 * re-architecting. Like {@link SpendActionCommand} the reducer **enforces nothing** — the
 * opener/continuation legality is the room's pre-resolve wall; this only sets state. A no-op when
 * nobody is acting (defensive — the room only folds it on the actor's turn). Its inverse is
 * {@link RestoreBudgetCommand} carrying the whole prior activation (lossless, like `spend_action`'s),
 * so undoing the opener batch clears the lock and refunds the charged action together.
 */
export type OpenAttackCommand = {
  type: "open_attack";
  actorId: string;
  /** The acting combatant making the attack (the lock's owner — `activation.turn.actor`). */
  combatantId: CombatantId;
  /**
   * Which RAW action this lock belongs to — stamped every append (idempotent within one
   * lock's lifetime; it never changes mid-lock).
   */
  action: "skirmish" | "barrage" | "full_tech";
  /** The weapon **instance key** this shot fired (`weaponInstanceKey`) — appended to the lock's `weapons` list. */
  weapon: string;
  /**
   * **Ordnance turn-virgin snapshot** — the
   * room's `checkOrdnanceWindow(state, attacker)` read at the PRE-resolve state (before
   * this shot's own cost/dice apply), stamped once onto the lock's `ordnanceWindow`
   * (`../types AttackLock`) for every later continuation to read instead of re-deriving.
   * Computed unconditionally (regardless of whether THIS opener's weapon is Ordnance) —
   * a later continuation shot may fire a DIFFERENT (Ordnance) weapon and needs "was the
   * turn virgin when the lock opened" either way. `undefined` only for a hand-built test
   * command; the room always supplies it for a true opener.
   */
  ordnanceWindow?: boolean;
  /**
   * The lock's **committed mount keys** (the opener's), stored as given (the reducer enforces
   * nothing). Absent keeps the lock's existing set; a Full Tech lock never carries one. See
   * {@link ../types AttackLock.mounts}.
   */
  mounts?: string[];
}

/**
 * **Close the mid-attack lock** — the small reducer command that clears the acting actor's
 * {@link ../types AttackLock}, ending the sequential attack action. The room folds it: (a) auto-
 * appended to a shot batch when **no legal remaining attack** is left (a Barrage: Superheavy fired
 * or two weapons fired; a Skirmish: its one rider fired), or (b) alone as `[close_attack]` for an
 * explicit `end_attack` (the abandon-after-one path). Like {@link OpenAttackCommand} the reducer
 * enforces nothing — it only drops the lock. A no-op when nobody is acting / no lock is open. Its
 * inverse is {@link RestoreBudgetCommand} carrying the whole prior activation, so undo restores the
 * lock exactly.
 */
export type CloseAttackCommand = {
  type: "close_attack";
  actorId: string;
  /** The acting combatant whose attack lock to clear (`activation.turn.actor`). */
  combatantId: CombatantId;
}

/**
 * **Convert a Barrage into a Skirmish** (`decisions/0049`'s 2026-09-24 amendment: Stop Firing
 * after one mount). The room folds it alone for a legal `stop_barrage_as_skirmish` intent, after
 * checking that every fired weapon sits on one mount and Skirmish is still usable this turn. It
 * re-prices the action on the acting actor's budget: one action point comes back (`actions + 1`,
 * `spent.actions - 1`), one `barrage` use leaves `actionUses` and one `skirmish` use enters it,
 * and the attack lock is dropped. Like {@link CloseAttackCommand} the reducer enforces nothing
 * beyond "someone is acting"; a no-op otherwise. Its inverse is {@link RestoreBudgetCommand}
 * carrying the whole prior activation, so undo restores the Full spend and reopens the lock.
 */
export type ConvertBarrageToSkirmishCommand = {
  type: "convert_barrage_to_skirmish";
  actorId: string;
  /** The acting combatant whose Barrage converts (`activation.turn.actor`). */
  combatantId: CombatantId;
}

/**
 * **Grant Overcharge** — the action-economy half of an Overcharge,
 * folded by the room alongside the heat resolution (`batch[apply_resolved, grant_overcharge]`)
 * so the whole reactor push is one atomic, undoable unit. Unlike the user-facing {@link
 * BoostCommand}, this is a **room-folded grant the reducer never gates** (the once-per-turn /
 * mech-only / on-turn walls are the room's pre-resolve `checkOverchargeLegality`, like
 * `spend_action` sits behind `checkBudget`): on apply it **grants +1 Quick action** to the
 * acting unit's `turnBudget.actions` (RAW: a free Quick action this turn — Core p.78) **and**
 * records one use onto `turnBudget.actionUses["overcharge"]` (the once-per-turn ledger — no
 * single-purpose `overcharged` boolean; Overcharge is just one more id in it). A no-op when nobody is acting
 * (defensive — the room only folds it on the acting unit's turn). Its inverse is {@link
 * RestoreBudgetCommand} carrying the whole prior activation, so undo restores BOTH the granted
 * action **and** the cleared ledger entry — the same lossless whole-budget capture Boost uses.
 */
export type GrantOverchargeCommand = {
  type: "grant_overcharge";
  actorId: string;
  /** The unit Overcharging — the active actor whose budget gains the Quick action. */
  combatantId: CombatantId;
}

/**
 * **Grant Action Allowance** (e.g. the Everest's "Initiative" frame trait: "1/scene the Everest
 * may take any quick action as a free action") — the room-folded budget grant a
 * `request_activate` naming a **generic bonus-action-granting entity id** triggers, mirroring
 * {@link GrantOverchargeCommand} exactly (a room-folded grant the reducer never gates — the
 * once-per-scene wall is the room's `checkGrantedActionLegality` reading the entity's frozen
 * affordance record's `cap`, like any other capped granted action, not a bespoke check here): on
 * apply it **grants +1 Quick action** to the acting unit's `turnBudget.actions`. Unlike
 * Overcharge, it carries **no own ledger stamp** — the 1/scene consume already rides the
 * generic `spend_action_use` sibling folded alongside ANY capped `request_activate` (see
 * `encounterRoom.ts`'s sibling-fold block), so a second, redundant ledger write here would
 * double-book the same cadence. Which activations fold this sibling is decided GENERICALLY,
 * never from an enumerated entity-id list: `encounterRoom.ts`'s `grantsFreeQuickAction` reads
 * the activation's OWN resolved steps for a bonus grant of the reserved
 * `GRANT_FREE_QUICK_ACTION_SENTINEL` (`@lancer-vtt/domain`) — a content-authored signal (any
 * overlay entity's `action`-kind clause can grant itself this sentinel via the
 * `grant_action_allowance` DSL atom), so a future CORE-power free-action grant needs no
 * engineering change, only content. A no-op when nobody is acting (defensive — the room only
 * folds it on the acting unit's turn). Its inverse is {@link RestoreBudgetCommand} carrying the
 * whole prior activation, the same lossless whole-budget capture Overcharge/Boost use.
 */
export type GrantActionAllowanceCommand = {
  type: "grant_action_allowance";
  actorId: string;
  /** The unit activating Initiative (or a future allowance-granting trait) — the active actor whose budget gains the Quick action. */
  combatantId: CombatantId;
}

/**
 * **Prepare** — the user-facing gameplay command that arms a held action: RAW's "as a quick
 * action, ready any other quick action with a trigger" (Core pp. 71–72). Like
 * {@link BoostCommand} this is a Tier-1 hard-enforced
 * command that **self-enforces the DOMAIN-only legality inside the reducer** — acting actor,
 * ≥1 Quick action remaining, `held.readiedActionId` not already used this turn (the
 * once-per-turn ledger; a readied Quick Tech counts its per-option slot,
 * `quickTechOptionKey`, per Core p.69), no existing held record (at most one per combatant), and
 * no open attack lock (a held gotcha — Prepare is a quick action, so it's blocked by the
 * same "finish or end the attack first" wall {@link MoveTokenCommand} enforces).
 *
 * **The RULES-layer gates (Ordnance window, Loading, status legality for the readied verb)
 * are checked by the room BEFORE this command is issued** (`backend/src/encounterRoom.ts`'s
 * `applyPrepare`) — `@lancer-vtt/domain` cannot import `@lancer-vtt/rules`
 * (`checkOrdnance`/`checkLoaded`/`checkActorStatusLegality` all live there), so this command
 * arrives already legal on that front, mirroring how `resolveHide`'s cover check runs in the
 * room ahead of its own budget-gated command. On apply: sets `activation.heldActions[combatantId]
 * = held`, charges 1 Quick action point, and stamps the once-per-turn ledger with
 * `held.readiedActionId` (plus the per-option `quick_tech:<option>` slot for a readied Quick
 * Tech) — one atomic effect, folded directly here rather than as a second
 * batched command, since Prepare is fully self-enforcing like Boost, not a room-folded system
 * stamp. Its inverse is
 * `restore_budget` carrying the whole prior activation (lossless, like Boost's).
 */
export type PrepareCommand = {
  type: "prepare";
  actorId: string;
  /** The combatant preparing — must be the active actor; else a clean reject. */
  combatantId: CombatantId;
  /** The armed held-action record (readied verb + optional weapon/mount + trigger text). */
  held: HeldAction;
}

/**
 * **Drop the hold** — the preparer's voluntary release: RAW
 * "you may voluntarily drop the hold to regain your reactions." Clears
 * `activation.heldActions[combatantId]` (a no-op — never rejects — when nothing is held,
 * mirroring `close_attack`'s defensive no-op shape) and, by that clearing, lifts the
 * held-action lockout immediately (move/action/reaction all read `heldActions` live, so there
 * is nothing else to "restore" — dropping IS the unlock). Unlike Prepare this carries no
 * economy cost/refund (RAW attaches none to dropping a hold). Its inverse is `restore_budget`
 * carrying the whole prior activation, so undo re-arms the exact dropped record.
 */
export type DropPrepareCommand = {
  type: "drop_prepare";
  actorId: string;
  /** The combatant dropping its hold. */
  combatantId: CombatantId;
}

// ── action usage limits ────────────────────────────────────────────────────────────

/**
 * **Spend a per-round or per-scene action use** — the self-enforcing vehicle for the
 * round/scene grains of the shared usage predicate, mirroring `boost`'s self-enforcing
 * shape: the reducer itself gates via `canUseRoundAction`/`canUseSceneAction` (absent =
 * full, consumed-count polarity) and rejects a spent use as a logged no-op — no external
 * room gate needed, unlike `spend_action`/`apply_resolved` (which the room pre-gates before
 * folding). `combatantId` is the ledger owner — round/scene grains are per-combatant
 * regardless of who is acting (mirrors `reactionUses`'s shape, unlike the per-turn
 * `actionUses` which lives inside the acting unit's own budget). `max` is the per-cadence
 * cap (default 1), supplied by the caller — typically sourced from the frozen
 * granted-action descriptor / weapon `Limited {N}`.
 *
 * **`grain: "round"`** bumps {@link ../types ActivationState.actionRoundUses}
 * `[combatantId][actionId]` — its inverse is `restore_budget` (the whole-activation
 * snapshot every other activation-mutating command uses; a ledger increment can't invert
 * by delta alone once other activity has touched the entry).
 * **`grain: "scene"`** rides `current.affordanceState` via an `affordance_use_set` step
 * (`affordance-table` Phase 3.1 — it used to write the `scene_use:` prefix of
 * `current.resources`, which is deleted). It keeps Loading's `prevAbsent`-style presence
 * discipline ("reset = delete the key") rather than Overcharge's plain `resource_delta`: a
 * spend-then-undo from a truly absent key must restore genuine absence, not an explicit `0`
 * residue. Its inverse is `apply_resolved` carrying the inverted step (`invertSteps`), which
 * drops the `uses` field — and the entry with it, when nothing else is on it.
 */
export type SpendActionUseCommand = {
  type: "spend_action_use";
  actorId: string;
  /** The combatant whose round/scene ledger this use is stamped onto. */
  combatantId: CombatantId;
  /**
   * The action id this use is recorded under (a free string — the ledger key). **The referee folds
   * the class-resolved AFFORDANCE key here, never the raw `intent.action`**
   * (`refereeIntent.ts`'s `affordanceFor` → `resolveAffordance`, `decisions/0176` ruling 3): a bare
   * granted id and its composite name the same affordance, so both must bill one slot or one entry
   * gets two full allowances. The matching read (`checkGrantedActionLegality`'s cap leg) resolves
   * through the same door, so read and write can't name different slots.
   */
  actionId: string;
  /** Which per-cadence substrate to stamp. */
  grain: "round" | "scene";
  /** The cadence's cap (default 1 — RAW's usual "once"). */
  max?: number;
  /**
   * Charge pooling: when the spend is for the resolved affordance's `limited` pool and
   * `limited.pool` is set, the CALLER threads it through here so
   * the reducer stamps the ledger under `pool` rather than `actionId` — the SAME key every
   * other composite id minted off the same item pools onto (a thrown grenade AND a deployable
   * mine drawing from one RAW `Limited 3` charge count). Absent for every non-pooled cap (the
   * common case), in which case the ledger keys on `actionId` unchanged.
   */
  pool?: string;
}

// ── resolution tier ──────────────────────────────────────────────────────────────

/**
 * **The resolution command** — the *output* of the authority's
 * `resolve` pass (in `@lancer-vtt/rules`): a fully-resolved **step list** with
 * every die drawn and every outcome recorded. It is **not** something a client
 * mints directly — a client sends an *intent* (`RequestAttack`, in `shared/`),
 * the authority resolves it into this command, and *this* is what flows through
 * the reducer, the retained log, and the broadcast.
 *
 * The reducer applies it **rules-free** via `applyResolved` (it never re-rolls or
 * re-decides — the draws are recorded), and its inverse is `apply_resolved`
 * carrying the *inverted* step list (grounded steps' deltas reversed, record-only
 * steps dropped). So a resolution undoes exactly like any other command, and
 * redo re-applies the original recorded outcome — version-stable.
 *
 * `kind`/`intentRef` are an optional breadcrumb to what produced the steps (e.g.
 * `"attack"` and the originating intent), purely for the play-by-play / audit log;
 * the reducer reads only `steps`.
 */
export type ApplyResolvedCommand = {
  type: "apply_resolved";
  actorId: string;
  /** The recorded resolved step list — the draw-and-record output of `resolve`. */
  steps: ResolvedStep[];
  /** Optional breadcrumb: what kind of resolution produced these steps. */
  kind?: string;
  /**
   * **Inert "no bonus damage" marker** (Core p.71/p.70: a Skirmish/Barrage Aux rider "doesn't
   * deal bonus damage") — stamped `true` on a rider shot's resolution (never on a primary's).
   * There is **no bonus-damage suppression engine** — nothing reads this flag to strip
   * anything, so it is a pure breadcrumb. Bonus damage itself does exist, as attack-triggered
   * `extra_damage` riders (`ms_hunter_lock`, `t_crack_shot-2`), but neither suppression nor
   * area halving is wired to them. Kept so a future bonus-damage class has a marker to consume
   * and suppress on immediately. `undefined` for every non-rider resolution (a primary
   * attack/Skirmish/Barrage shot never sets it).
   */
  noBonus?: boolean;
  /**
   * **A GM override resolution** (`decisions/0209`): the steps came from a `gm_force`, which skipped
   * every rule check. Inert to the reducer; it rides the retained log so the undo feed and any
   * replay reader see the action was forced, not legal.
   */
  forced?: true;
}

// ── batch + unions ───────────────────────────────────────────────────────────────

/**
 * Apply a list of encounter commands atomically. The generic batch shape from
 * `shared/` reused at the type level; `applyWithReducer` owns the machinery
 * (atomic apply + reversed-inverse composition).
 */
export type EncounterBatchCommand = Batch<EncounterCommand>;


/**
 * **Grant an ad-hoc GM ruling** — the GM lands a *mechanically real*
 * boon or bane on a unit mid-encounter, in two clicks, with a stated reason, without authoring a
 * pack entry or restarting the world. The command plants a {@link ../encounter/types
 * StatusInstance} carrying a {@link ../encounter/types RulingSpec}; `@lancer-vtt/rules`'
 * `compileRuling` turns that spec into ordinary effect clauses at the one status-gather site, so
 * the grant folds into attack math exactly like an authored status does.
 *
 * **GM-only manual tier, NOT force tier.** The two-command-tiers doctrine pairs a
 * rules-enforced gameplay command with a labelled GM force twin (`move_token`/`place_token`).
 * The operative test is whether the command is the force-override *of* a gameplay sibling —
 * and an ad-hoc ruling has none: no player, and no other actor, mints rulings under any tier.
 * It therefore belongs to the `set_concealed`/`set_disclosure`/`edit_combatant_base` family,
 * exactly as {@link SetControllerCommand} does, and for the same reason.
 *
 * **Deliberately NOT a widened `apply_status`.** `apply_status` is `"player-conditional"` — a
 * player may issue it against a unit it controls. Hanging a `RulingSpec` off it would let any
 * player mint real mechanics on their own unit, which is the entire wall this separate verb
 * exists to keep standing.
 *
 * **Replaces (or, with `stack`, stacks onto) rather than rejecting a same-named instance.** Unlike `apply_status`'s
 * duplicate-name hard reject, re-granting is what a GM actually does at the table (a second
 * "Called Shot" with a new reason, or fixing a typo'd one). The inverse is
 * {@link RestoreStatusesCommand} carrying the whole prior status array verbatim, which is
 * lossless by construction and needs no field-by-field rebuild.
 */
export type GrantRulingCommand = {
  type: "grant_ruling";
  actorId: string;
  combatantId: CombatantId;
  /**
   * The status name the ruling rides. Free text, like `apply_status`'s — but gated at the
   * referee tier against the intrinsic/hardcoded/authored name sets, so a ruling can never
   * shadow a status the engine reads outside the overlay.
   */
  status: string;
  /** The ruling itself. Its `reason` is required — see {@link ../encounter/types RulingSpec}. */
  ruling: RulingSpec;
  /**
   * How long the ruling lasts. Omitted defaults to `until_removed`, the manual-tier default —
   * correct for a `consumeOnAttack` ruling, which removes itself. A duration-flavoured ruling
   * ("until the end of your turn") passes `{ kind: "turn", edge: "end", who: "target" }`.
   */
  expiry?: StatusExpiry;
  /**
   * The live `ActivationState.turnOrdinal` at grant time, carried onto the instance so a
   * `turn`-kind expiry means genuinely NEXT turn rather than the turn it was granted on. Same
   * explicit-at-emission discipline as every other `appliedTurn` writer — never defaulted in
   * the reducer, because that construction path also replays inverses.
   */
  appliedTurn?: number;
  /**
   * **Stack onto a same-named ruling instead of replacing it.** When the unit already carries
   * a ruling of this name, the new instance takes this command's spec with `stacks` set to the
   * old count plus this grant's (each absent counts as 1), so granting Inspired twice is one
   * "Inspired 2" chip worth +2 accuracy. With no same-named ruling it grants as usual. Omitted,
   * the grant replaces (the re-grant-to-fix-a-reason path above). The inverse is the same
   * `restore_statuses` either way, so each stacked grant is one undo step.
   */
  stack?: boolean;
};

/**
 * **Restore a combatant's whole status list to a captured snapshot** — NOT user-facing: it
 * exists purely as the lossless inverse of {@link GrantRulingCommand}, in the house `restore_*`
 * idiom (`restore_combatant`/`restore_pos`/`restore_budget`).
 *
 * **Why a wholesale snapshot rather than a symmetric `remove_status`.** A ruling's mechanics
 * live entirely on its instance, and `grant_ruling` may have *replaced* a prior instance of the
 * same name. A `remove_status` inverse would undo the grant but lose whatever it displaced; and
 * its own inverse rebuilds an `apply_status` from a closed facet list, which silently drops any
 * facet the list forgot. Capturing the array verbatim has no facet list to keep in sync — it
 * cannot go stale when a `StatusInstance` field is added.
 *
 * Its own inverse is another `restore_statuses` carrying the pre-restore array, so undo/redo
 * round-trips byte-identically in both directions. Unvalidated, like every internal `restore_*`.
 */
export type RestoreStatusesCommand = {
  type: "restore_statuses";
  actorId: string;
  combatantId: CombatantId;
  /** The captured status list to write back wholesale. */
  statuses: StatusInstance[];
};

/**
 * **Grant extra movement to the acting unit** — the GM's "you can get there, take the extra
 * movement" made real in the budget. Mirrors {@link BoostCommand}'s arithmetic
 * (`move: budget.move + cells`) **without** Boost's action cost, its once-per-turn ledger
 * stamp, or its tactical status gates: it is a GM grant, not the RAW Boost action, so a Slowed
 * or Grappled unit can receive it.
 *
 * **What it does NOT drop** — the acting-unit requirement, which is *structural* rather than
 * tactical (a force-apply command drops budget/turn/path constraints, never a structural
 * invariant). `turn.budget` only exists for the unit mid-turn, so a grant aimed anywhere else
 * has nowhere to land. It is a hard reject in the reducer, not a silent no-op — and unlike
 * {@link GrantActionAllowanceCommand}, this command has no system-issued caller to break, so
 * the wall can live in the reducer rather than at the referee tier.
 *
 * **Clears the flight heading, as Boost does** (developer ruling 2026-10-01, `decisions/0079`):
 * extra movement is a fresh movement grant, and RAW lets a fresh grant fly a new direction.
 *
 * **Authored content does not use this command.** Its effects-atom peer is the `grant_move` atom,
 * which emits a {@link import("./steps").MoveBudgetDeltaStep} (Ace's Afterburners was the first
 * customer). Do not grow this command to cover authored content.
 *
 * Its inverse is {@link RestoreBudgetCommand} carrying the whole prior activation — lossless,
 * exactly like Boost's.
 */
export type GrantMoveCommand = {
  type: "grant_move";
  actorId: string;
  /** The unit to grant movement to. Must BE the acting unit (see above). */
  combatantId: CombatantId;
  /** How many cells of extra movement. Explicit rather than derived from Speed, so the command records exactly what it granted and replays identically. */
  cells: number;
};

/** Every reified encounter state mutation (manual tier). */
export type EncounterCommand =
  | AddCombatantCommand
  | RemoveCombatantCommand
  | SetHpCommand
  | SetHeatCommand
  | SetStructureCommand
  | SetStressCommand
  | SetBurnCommand
  | SetAffordanceStateCommand
  | SetWeaponLoadedCommand
  | ApplyStatusCommand
  | RemoveStatusCommand
  | GrantRulingCommand
  | GrantMoveCommand
  | RestoreStatusesCommand
  | SetCombatantNameCommand
  | SetConcealedCommand
  | SetDisclosureCommand
  | SetTokenImageCommand
  | SetHpDisclosureCommand
  | RenameEncounterCommand
  | EndCombatCommand
  | ReopenCombatCommand
  | SetGridModeCommand
  | ResizeGridCommand
  | SetEnvironmentCommand
  | SetGroundCommand
  | SetSitrepCommand
  | EditCombatantBaseCommand
  | SetControllerCommand
  | SetDoorStateCommand
  | RestoreDoorStateCommand
  | MoveTokenCommand
  | WalkTokenCommand
  | PlaceTokenCommand
  | TeleportTokenCommand
  | StandUpCommand
  | RestoreStandCommand
  | SetTerrainCommand
  | SetEdgeCommand
  | ApplyTerrainMapCommand
  | SetRoomCommand
  | RemoveRoomCommand
  | AddAnnotationCommand
  | RemoveAnnotationCommand
  | SetAnnotationCommand
  | OrderCombatantsCommand
  | EndRoundCommand
  | ActivateUnitCommand
  | EndTurnCommand
  | StampActivatedCommand
  | UnstampActivatedCommand
  | RestoreCombatantCommand
  | RestoreCombatantBaseCommand
  | RestorePosCommand
  | SetActivationCommand
  | SpendActionCommand
  | SpendReactionCommand
  | RecordMoveReactionDeclineCommand
  | SetSplitMoveCommand
  | RestoreBudgetCommand
  | BoostCommand
  | GrantOverchargeCommand
  | GrantActionAllowanceCommand
  | OpenAttackCommand
  | CloseAttackCommand
  | ConvertBarrageToSkirmishCommand
  | PrepareCommand
  | DropPrepareCommand
  | SpendActionUseCommand
  | ApplyResolvedCommand
  | EncounterBatchCommand;

/** An encounter command minus the batch wrapper — what the leaf reducer handles. */
export type EncounterLeafCommand = Exclude<EncounterCommand, EncounterBatchCommand>;
