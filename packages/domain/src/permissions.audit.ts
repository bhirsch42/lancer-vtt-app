/**
 * **The GM-only encounter-command classification table** — the closed-at-compile-time posture
 * applied to gates instead of wire payloads. `/ws/game` does the same thing for its wire union
 * (`backend/src/gameRoom.ts`'s `GmOnlyMessageType` + `GM_ONLY_REFUSAL_VERB`, whose refusal-copy
 * table `satisfies Record<GmOnlyMessageType, string>`, so a new gate without an entry fails
 * `bun run typecheck`). This mirrors that trick for the OTHER command room: every
 * {@link EncounterCommand} variant, classified by who may issue it per
 * {@link canIssueEncounter} (`./permissions.ts`).
 *
 * **The whole point:** `ENCOUNTER_COMMAND_CLASS` is `satisfies Record<EncounterCommand["type"],
 * EncounterCommandClass>`, so adding a member to the `EncounterCommand` union (`./encounter/
 * commands.ts`) and forgetting to classify it here is a compile error, not a silent gap. That
 * gap is a real bug class: `RoomInspectorBody` once shipped `set_room`/`remove_room` write
 * controls with NO capability prop at all, because nothing forced anyone to notice the command
 * had a frontend affordance that needed one.
 *
 * **The three classes** (a fourth axis beyond `canIssueEncounter`'s binary allow/deny):
 *   - `"gm-only"` — `canIssueEncounter` denies any non-GM unconditionally, no ownership
 *     carve-out, and the command's own frontend affordance (when one exists) is a first-class
 *     GM action a player is meant to never see at all (map/scene authoring, round flow, base
 *     edits, disclosure).
 *   - `"player-conditional"` — `canIssueEncounter` allows a non-GM when it owns/controls the
 *     named target (a combatant it controls, an annotation it authored, a pilot-owned spawn) —
 *     genuinely player-issuable, gated by ownership rather than role.
 *   - `"system-issued"` — `canIssueEncounter` denies any non-GM (same wire-level shape as
 *     `"gm-only"`), but the command is never dispatched by ANY human client, GM included — the
 *     room folds it server-side alongside an accepted resolution/intent (turn-economy bookkeeping,
 *     Barrage/Skirmish lock open-close). A `"system-issued"` command with a frontend sender would
 *     itself be a bug worth investigating.
 *
 * **The runtime half** (`permissions.test.ts`'s `describe("ENCOUNTER_COMMAND_CLASS ...")` block)
 * cross-checks the `"gm-only"` rows that DO have a frontend sender — the class a leak comes from
 * — by asserting `canIssueEncounter` actually denies a player, reusing that file's existing
 * fixtures. It is deliberately NOT exhaustive over every row: ~50 synthetic command instances
 * would buy no extra signal over the compile-time table alone, and the frontend-sender subset is
 * where a real regression would actually reach a live client.
 */
import type { EncounterCommand } from "./encounter/commands";

export type EncounterCommandClass = "gm-only" | "player-conditional" | "system-issued";

/**
 * One row per {@link EncounterCommand} variant, from a sweep of the whole `canIssueEncounter`
 * switch for a frontend dispatch site. The trailing comment on each `"gm-only"`/`"system-issued"`
 * row says where that command is (or isn't) sent from the browser. `"player-conditional"` rows
 * are commented briefly — they are legitimately player-issuable, gated by ownership not role.
 */
export const ENCOUNTER_COMMAND_CLASS = {
  // ── player-conditional — gated by ownership (`controls`/`controlsAndNotCascading`), not role ──
  add_combatant: "player-conditional", // objectAuthoring.ts / deploy picker — a player spawns its own combatant
  remove_combatant: "player-conditional", // GM/owner remove-unit control
  set_hp: "player-conditional", // unit vital stepper — owner or GM
  set_heat: "player-conditional", // unit vital stepper — owner or GM
  apply_status: "player-conditional", // StatusEditor — owner or GM
  remove_status: "player-conditional", // StatusEditor — owner or GM
  set_combatant_name: "player-conditional", // NameField on the unit inspector — owner or GM
  move_token: "player-conditional", // CombatStage token drag/click-to-move — the gameplay move
  walk_token: "gm-only", // minted by the forced move referee (`gm_force` of `request_move`, decisions/0209)
  teleport_token: "player-conditional", // owner's own unit
  stand_up: "player-conditional", // owner's own unit
  restore_stand: "player-conditional", // internal inverse of stand_up
  add_annotation: "player-conditional", // CombatStage draw tools — everyone may draw
  remove_annotation: "player-conditional", // CombatStage eraser/click-erase — owner or GM
  set_annotation: "player-conditional", // CombatStage annotation recolor — owner or GM
  activate_unit: "player-conditional", // self-activation of an owned unit
  end_turn: "player-conditional", // inspector END TURN / PASS — a player ends its own unit's turn
  restore_combatant: "player-conditional", // internal inverse of remove_combatant
  restore_pos: "player-conditional", // internal inverse of move_token/teleport_token
  boost: "player-conditional", // owner's own unit
  prepare: "player-conditional", // owner's own unit
  drop_prepare: "player-conditional", // owner's own unit
  spend_action_use: "player-conditional", // owner's own unit
  apply_resolved: "player-conditional", // THE LOAD-BEARING CASE — gated on the attacker/source, not the touched target
  batch: "player-conditional", // allowed only when every child command is (atomic)

  // ── gm-only — canIssueEncounter denies any non-GM unconditionally ──────────────────────────
  set_room: "gm-only", // CombatWindows.tsx RoomInspectorBody (isGm-gated); combatAuthoring.ts room-box tool (isGm + viewMode==="edit")
  remove_room: "gm-only", // CombatWindows.tsx RoomInspectorBody (isGm-gated); combatAuthoring.ts room-box tool (isGm + viewMode==="edit")
  set_terrain: "gm-only", // combatAuthoring.ts terrain brush — EDIT rail (viewMode==="edit", GM-only reachable)
  set_edge: "gm-only", // combatAuthoring.ts wall tool — EDIT rail
  place_token: "gm-only", // objectAuthoring.ts OBJECTS tool — EDIT-only
  resize_grid: "gm-only", // CombatWindows.tsx TERRAIN window — EDIT-only
  set_environment: "gm-only", // CombatWindows.tsx TERRAIN window — EDIT-only
  set_ground: "gm-only", // TERRAIN window Ground picker — EDIT-only
  end_round: "gm-only", // CombatWindows.tsx turn panel — canManageTurns={isGm}
  edit_combatant_base: "gm-only", // CombatWindows.tsx EditInspectorBody (EDIT-only) + baseEdit.ts's BaseEditPanel (canEditBase={isGm})
  restore_combatant_base: "gm-only", // no frontend sender — internal inverse of edit_combatant_base
  set_structure: "gm-only", // no frontend sender — CLI `set-structure` (gm-state-setters)
  set_stress: "gm-only", // no frontend sender — CLI `set-stress`
  set_burn: "gm-only", // no frontend sender — CLI `set-burn`
  set_affordance_state: "gm-only", // no frontend sender — CLI `set-charge`
  set_weapon_loaded: "gm-only", // UnitSheet weapon row RELOAD control (GM only) + CLI `reload-weapon`
  set_controller: "gm-only", // EditInspectorBody.tsx's CONTROL panel (EDIT is GM-only reachable) — the owner row re-homes, the grants row writes the co-list/view-grant list; the "no frontend sender" note here was stale from Phase D
  set_door_state: "gm-only", // CombatWindows.tsx DoorToggle — gated by isGm directly, matching the server wall exactly (a canControl-style gate would be a DIFFERENT predicate: a dead button for the player controlling the object)
  restore_door_state: "gm-only", // no frontend sender — internal inverse of set_door_state
  grant_ruling: "gm-only", // CombatWindows.tsx RulingPalette — GM-gated band in the PLAY inspector
  restore_statuses: "gm-only", // no frontend sender — internal inverse of grant_ruling
  grant_move: "gm-only", // CombatWindows.tsx RulingPalette — GM grant of extra movement; no system issuer, unlike grant_action_allowance
  grant_action_allowance: "gm-only", // CombatWindows.tsx RulingPalette; the room ALSO folds it alongside an accepted request_activate (Initiative), so both issuers are live
  set_concealed: "gm-only", // CombatWindows.tsx ConcealToggle — canConceal={isGm}
  set_disclosure: "gm-only", // disclosure.ts DisclosureControl — canConceal={isGm}
  set_token_image: "gm-only", // TokenImageControl.tsx in the unit inspector — rendered only when isGm
  set_hp_disclosure: "gm-only", // disclosure.ts TERRAIN window global toggle — canConceal={isGm}/GM-only surface
  rename_encounter: "gm-only", // no frontend sender
  end_combat: "gm-only", // EndCombatPanel.tsx (END COMBAT) — GM-only by its call site in CombatApp
  reopen_combat: "gm-only", // REOPEN COMBAT (GmDirectivePanel.tsx, the GM-only DIRECTOR) and `lvtt encounter reopen`; also the inverse of end_combat
  set_grid_mode: "gm-only", // no frontend sender
  set_sitrep: "gm-only", // no frontend sender
  apply_terrain_map: "gm-only", // no frontend sender (scene-preset apply — CLI/authoring only today)
  order_combatants: "gm-only", // no frontend sender
  set_activation: "gm-only", // no frontend sender — carries the WHOLE ActivationState; a player's own activate_unit/end_turn round-trip via undo instead

  // ── system-issued — folded by the room alongside an accepted resolution/intent; never a ──────
  // ── human client's direct command, GM included ─────────────────────────────────────────────
  stamp_activated: "system-issued", // no frontend sender — folded alongside an accepted Dismount/Eject/Mount resolution
  unstamp_activated: "system-issued", // no frontend sender — folded alongside an accepted Dismount/Eject/Mount resolution
  spend_action: "system-issued", // no frontend sender — folded alongside an accepted resolution
  spend_reaction: "system-issued", // no frontend sender — folded alongside an accepted attacker's resolution batch (Brace)
  record_move_reaction_decline: "system-issued", // no frontend sender — refereeMove folds it into a request_move plan carrying a recorded checkpoint "decline"
  set_split_move: "system-issued", // no frontend sender — refereeMove folds it into a Covering Fire split move's two halves
  restore_budget: "system-issued", // no frontend sender — undo inverse of spend_action/spend_reaction
  grant_overcharge: "system-issued", // no frontend sender — folded alongside an accepted Overcharge intent
  open_attack: "system-issued", // no frontend sender — folded into an accepted attack shot batch (Barrage/Skirmish lock)
  close_attack: "system-issued", // no frontend sender — folded into an accepted attack shot batch (Barrage/Skirmish lock)
  convert_barrage_to_skirmish: "system-issued", // no frontend sender — folded for an accepted stop_barrage_as_skirmish intent
} satisfies Record<EncounterCommand["type"], EncounterCommandClass>;
