/**
 * The **visibility predicates** an {@link import("./encounterRoomCore").EncounterRoom} filters its
 * two outbound records through: the per-viewer wire-event filter ({@link eventConcealedFrom}) and
 * the viewer-agnostic durable-feed suppression check ({@link feedOmitted}/{@link concealedEither}),
 * plus the combatant-id extraction ({@link commandCombatantIds}/{@link encounterCommandCombatantIds})
 * both are keyed on. Pure functions over state + command — no room state, no `this`.
 */
import {
  omissionTriggered,
  visibleTo,
  type ActorRole,
  type CombatantId,
  type EncounterCommand,
  type EncounterLeafCommand,
  type EncounterState,
} from "@lancer-vtt/domain";
import { stepsCombatantIds } from "@lancer-vtt/rules";

/**
 * Every combatant id a leaf encounter command directly names — the feed-suppression check for
 * `onApplied`'s command-line bridge. `apply_resolved`
 * (a resolution) never reaches `onApplied` — resolutions bridge through {@link
 * EncounterRoom.broadcastResolution} instead — but is covered here anyway for exhaustiveness
 * (a defensive no-op path is worse than a silent gap). Terrain/room/meta commands and the
 * budget/activation-ledger commands name no combatant and return `[]`.
 */
function commandCombatantIds(c: EncounterLeafCommand): CombatantId[] {
  switch (c.type) {
    case "add_combatant":
      return [c.combatant.id];
    case "restore_combatant":
      return [c.combatant.id];
    case "apply_resolved":
      return stepsCombatantIds(c.steps);
    case "set_door_state":
      return [c.unit];
    case "restore_door_state":
      return Object.keys(c.statuses);
    case "record_move_reaction_decline":
      return [c.watcherId, c.moverId];
    case "set_split_move":
      return c.split !== undefined ? [c.split.moverId, c.split.shooterId] : [];
    case "remove_combatant":
    case "set_hp":
    case "set_heat":
    case "set_structure":
    case "set_stress":
    case "set_burn":
    case "set_affordance_state":
    case "set_weapon_loaded":
    case "apply_status":
    case "remove_status":
    case "grant_ruling":
    case "restore_statuses":
    case "grant_move":
    case "set_combatant_name":
    case "set_concealed":
    case "set_disclosure":
    case "set_token_image":
    case "edit_combatant_base":
    case "restore_combatant_base":
    case "set_controller":
    case "move_token":
    case "walk_token":
    case "place_token":
    case "teleport_token":
    case "restore_pos":
    case "stand_up":
    case "restore_stand":
    case "activate_unit":
    case "end_turn":
    case "stamp_activated":
    case "unstamp_activated":
    case "spend_reaction":
    case "boost":
    case "grant_overcharge":
    case "grant_action_allowance":
    case "open_attack":
    case "close_attack":
    case "convert_barrage_to_skirmish":
    case "prepare":
    case "drop_prepare":
    case "spend_action_use":
      return [c.combatantId];
    case "rename_encounter":
    case "end_combat":
    case "reopen_combat":
    case "set_grid_mode":
    case "resize_grid":
    case "set_hp_disclosure":
    case "set_environment":
    case "set_ground":
    case "set_sitrep":
    case "set_terrain":
    case "set_edge":
    case "apply_terrain_map":
    case "set_room":
    case "remove_room":
    case "add_annotation":
    case "remove_annotation":
    case "set_annotation":
    case "order_combatants":
    case "end_round":
    case "set_activation":
    case "spend_action":
    case "restore_budget":
      return [];
  }
}

/** Every combatant id an encounter command names, recursing through a `batch`. */
export function encounterCommandCombatantIds(command: EncounterCommand): CombatantId[] {
  if (command.type === "batch") return command.commands.flatMap(encounterCommandCombatantIds);
  return commandCombatantIds(command);
}

/**
 * Is `id` concealed **from `viewerSlot`/`role`** in either `before` or `after` (the
 * event-breadcrumb filter)? A `remove_combatant` event's combatant is gone from the POST-apply
 * `after.combatants` — the gotcha this seam exists to close —
 * so `before` alone can classify it; a `set_concealed(true)` event's combatant is only
 * concealed as of `after`, so both snapshots must be checked. Viewer-aware (GM/owner still see
 * everything) via {@link visibleTo} — distinct from the viewer-agnostic feed check below.
 */
type EventConcealedFromArgs = {
  id: CombatantId;
  viewerSlot: string;
  role: ActorRole;
  before: EncounterState;
  after: EncounterState;
}

export function eventConcealedFrom(args: EventConcealedFromArgs): boolean {
  const { id, viewerSlot, role, before, after } = args;
  const preC = before.combatants[id];
  if (preC !== undefined && !visibleTo({ combatant: preC, viewerSlot, role, state: before })) return true;
  const postC = after.combatants[id];
  if (postC !== undefined && !visibleTo({ combatant: postC, viewerSlot, role, state: after })) return true;
  return false;
}

/**
 * Is `id` omitted from a NON-viewer-scoped audience in `state`? A thin **existence-check
 * wrapper** over `@lancer-vtt/domain`'s exported {@link omissionTriggered} — the one shared
 * core, which {@link visibleTo} consumes too (`concealed`; RAW Hidden never omits,
 * `decisions/0188`). Keep it a wrapper rather than re-implementing the trigger inline, so a
 * future change to it cannot silently diverge between the per-viewer wire and these surfaces.
 *
 * **The two deltas from {@link visibleTo} are audience semantics, not drift, and both live
 * here rather than in the core:**
 *   1. **No GM/controller exemption** — the surfaces this feeds (the durable COMMS feed, and
 *      the ephemeral `game_decision` card targeting at the {@link sendDecisionPrompt} site)
 *      have no per-socket audience to carve one for. See {@link concealedEither}'s doc.
 *   2. **A missing combatant (already removed) is NOT omitted** — `false`, deliberately. The
 *      before/after union in {@link concealedEither} is what covers a removed-while-still-secret
 *      unit, and it only works because this wrapper answers `false` on the `after` side. **Do
 *      not "simplify" this to `omissionTriggered(state.combatants[id]!)`** — that non-null
 *      assertion breaks the union for exactly the case it exists to catch.
 */
export function feedOmitted(state: EncounterState, id: CombatantId): boolean {
  const c = state.combatants[id];
  if (c === undefined) return false;
  return omissionTriggered(c);
}

/**
 * Was `id` omitted (concealed — see {@link feedOmitted}), **full stop** (no viewer — every player, GM/owner distinctions don't apply),
 * in either `before` or `after`? The durable feed has no per-socket audience to carve an
 * owner/GM exception for, unlike the live wire's viewer-aware
 * {@link eventConcealedFrom}. Mirrors the same before-or-after union for the same reason (a
 * removed omitted combatant is gone from `after`).
 */
export function concealedEither(id: CombatantId, before: EncounterState, after: EncounterState): boolean {
  return feedOmitted(before, id) || feedOmitted(after, id);
}
