/**
 * Compile-time exhaustiveness proof for `dispatchClassification.ts`'s two sets.
 * `HOOKED_COMMAND_TYPES`/`GENERIC_INTENT_TYPES` are typed
 * against `RefereeHookedCommand`/`GenericResolutionIntent` — two curated SUBSET unions someone
 * still has to hand-maintain — so that alone doesn't stop a brand-new `EncounterCommand`/
 * `EncounterIntent` member from silently landing in neither subset (unclassified, not wrong).
 *
 * The two `switch` statements below classify the FULL `EncounterLeafCommand`/`EncounterIntent`
 * unions (every member, not just the referee-hooked ones) with **no `default` case** — idiom of
 * `backend/src/encounterRoom.ts`'s own `commandCombatantIds`/`resolutionSource` exhaustive
 * switches. TypeScript's control-flow analysis requires every `switch` arm to return, so a
 * future member added to either full union that isn't listed in one of the case groups below
 * fails `bun run typecheck` ("not all code paths return a value") — a compile error, not a
 * silently-unclassified op — adding a union member forces this file to be touched.
 *
 * The runtime assertions are a thin belt-and-suspenders check that the two classifier functions
 * agree with the exported `Set`s — the REAL proof is `bun run typecheck` staying green.
 */
import { describe, expect, test } from "bun:test";
import type { EncounterLeafCommand } from "@lancer-vtt/domain";
import type { EncounterIntent } from "@lancer-vtt/shared";
import { GENERIC_INTENT_TYPES, HOOKED_COMMAND_TYPES } from "./dispatchClassification";

/** Classifies every `EncounterLeafCommand` member as "hooked" (a `refereeCommand` type) or "plain" (the room's trailing `applyCommand` fallback). Exhaustive — no `default`. */
function classifyCommand(type: EncounterLeafCommand["type"]): "hooked" | "plain" {
  switch (type) {
    case "activate_unit":
    case "end_turn":
    case "end_round":
    case "move_token":
    case "teleport_token":
    case "place_token":
    case "boost":
    case "prepare":
    case "set_door_state":
    case "grant_ruling":
    case "grant_action_allowance":
    case "remove_combatant":
    case "add_combatant":
    case "stand_up":
    case "remove_status":
    case "apply_status":
      return "hooked";
    case "set_hp":
    case "set_heat":
    case "set_structure":
    case "set_stress":
    case "set_burn":
    case "set_affordance_state":
    case "set_weapon_loaded":
    case "restore_statuses":
    case "grant_move":
    case "set_combatant_name":
    case "set_concealed":
    case "set_disclosure":
    case "set_token_image":
    case "set_hp_disclosure":
    case "rename_encounter":
    case "end_combat":
    case "reopen_combat":
    case "set_grid_mode":
    case "resize_grid":
    case "set_environment":
    case "set_ground":
    case "set_sitrep":
    case "edit_combatant_base":
    case "set_controller":
    case "restore_door_state":
    case "restore_stand":
    case "set_terrain":
    case "set_edge":
    case "apply_terrain_map":
    case "set_room":
    case "remove_room":
    case "add_annotation":
    case "remove_annotation":
    case "set_annotation":
    case "order_combatants":
    case "stamp_activated":
    case "unstamp_activated":
    case "restore_combatant":
    case "restore_combatant_base":
    case "restore_pos":
    case "set_activation":
    case "spend_action":
    case "spend_reaction":
    case "record_move_reaction_decline":
    case "set_split_move":
    case "restore_budget":
    case "grant_overcharge":
    case "grant_action_allowance":
    case "open_attack":
    case "close_attack":
    case "convert_barrage_to_skirmish":
    case "drop_prepare":
    case "spend_action_use":
    case "apply_resolved":
    // The GM override's walk is minted inside the forced move referee, which runs its hook chain
    // itself; it never takes `refereeCommand`'s raw-command hooks.
    case "walk_token":
      return "plain";
  }
}

/** Classifies every `EncounterIntent` member as "generic" (the seven `GenericResolutionIntent` types), "move" (`request_move`, `refereeMove`'s own entry point), "endTurn" (`request_end_turn`, `refereeEndTurn`'s own entry point — `silent-equipment-autopick` Phase 4, the identical pre-ladder relocation `request_move` got), or "bespoke" (every self/contest/deploy/identity/shared-gate-action intent the room routes off before the generic tail — NOT covered by either exported `Set`). Exhaustive — no `default`. */
function classifyIntent(type: EncounterIntent["type"]): "generic" | "move" | "endTurn" | "force" | "bespoke" {
  switch (type) {
    // The GM override wrapper (`decisions/0209`): the room routes it to `refereeForce` before the
    // shared ladder, and that door resolves the wrapped intent through the generic resolution half.
    case "gm_force":
      return "force";
    case "request_attack":
    case "request_barrage":
    case "request_activate":
    case "request_stabilize":
    case "request_overcharge":
    case "request_full_tech":
      return "generic";
    case "request_move":
      return "move";
    case "request_end_turn":
      return "endTurn";
    case "end_attack":
    case "stop_barrage_as_skirmish":
    case "request_hide":
    case "request_search":
    case "request_grapple_break":
    case "request_grapple_release":
    case "request_grapple_contest":
    case "request_disengage":
    case "request_shutdown":
    case "request_boot_up":
    case "request_self_destruct":
    case "request_dismount":
    case "request_eject":
    case "request_mount":
    case "request_jockey":
    case "request_jockey_menu":
    case "request_shake_off":
    case "request_ride":
    case "request_ride_dismount":
    case "request_reload":
    case "request_deploy_drone":
    case "request_deploy_mine":
    case "request_detect_mine":
    case "request_disarm_mine":
    case "request_detonate_mine":
    case "request_engage_compcon":
    case "request_take_back_compcon":
    // GM-adjudicated damage: bespoke like the rest of this arm, and routed PRE-ladder — but it is
    // the only member here with no actor at all (the GM is the source), so it collects no budget,
    // turn or status gate on the way in.
    case "request_gm_damage":
      return "bespoke";
  }
}

describe("dispatchClassification — exhaustiveness over the FULL union (referee-dispatch-table-dedup)", () => {
  test("every EncounterLeafCommand type classified \"hooked\" here is exactly HOOKED_COMMAND_TYPES", () => {
    const hookedByExhaustiveSwitch = new Set<string>();
    const allLeafCommandTypes: EncounterLeafCommand["type"][] = [
      "add_combatant", "remove_combatant", "set_hp", "set_heat", "set_structure", "set_stress", "set_burn", "set_affordance_state", "set_weapon_loaded", "apply_status", "remove_status",
      "grant_ruling", "restore_statuses", "grant_move",
      "set_combatant_name", "set_concealed", "set_disclosure", "set_token_image", "set_hp_disclosure",
      "rename_encounter", "set_grid_mode", "resize_grid", "set_environment", "set_ground", "set_sitrep",
      "edit_combatant_base", "set_controller", "set_door_state", "restore_door_state", "move_token", "walk_token", "place_token",
      "teleport_token", "stand_up", "restore_stand", "set_terrain", "set_edge",
      "apply_terrain_map", "set_room", "remove_room", "add_annotation", "remove_annotation",
      "set_annotation", "order_combatants", "end_round", "activate_unit", "end_turn",
      "stamp_activated", "unstamp_activated", "restore_combatant", "restore_combatant_base",
      "restore_pos", "set_activation", "spend_action", "spend_reaction", "record_move_reaction_decline", "set_split_move", "restore_budget",
      "boost", "grant_overcharge", "grant_action_allowance", "open_attack", "close_attack", "convert_barrage_to_skirmish",
      "prepare", "drop_prepare", "spend_action_use", "apply_resolved",
    ];
    for (const type of allLeafCommandTypes) {
      if (classifyCommand(type) === "hooked") hookedByExhaustiveSwitch.add(type);
    }
    expect(hookedByExhaustiveSwitch).toEqual(new Set(HOOKED_COMMAND_TYPES));
    // 11: `grant_ruling` and `grant_action_allowance` are hooked for PRE-apply gates, neither
    // for a followup chain (see `dispatchClassification.ts`'s own notes on those rows);
    // `remove_combatant` is hooked for the source-gone status expiry, and `add_combatant` for
    // the roster Bondmate plant; `stand_up` fires `on_action_taken` (Sea Legs); `remove_status`
    // runs the status-tie sweep (a removed Lock On takes Markerlit with it); `apply_status`
    // raises `source_gone` for a unit marked Destroyed by hand.
    expect(hookedByExhaustiveSwitch.size).toBe(16);
  });

  test("every EncounterIntent type classified \"generic\" here is exactly GENERIC_INTENT_TYPES, \"move\" is exactly request_move, and \"endTurn\" is exactly request_end_turn", () => {
    const genericByExhaustiveSwitch = new Set<string>();
    const moveByExhaustiveSwitch = new Set<string>();
    const endTurnByExhaustiveSwitch = new Set<string>();
    const allIntentTypes: EncounterIntent["type"][] = [
      "request_attack", "request_activate", "gm_force", "request_barrage", "end_attack", "stop_barrage_as_skirmish",
      "request_stabilize", "request_overcharge", "request_full_tech", "request_hide",
      "request_search", "request_grapple_break", "request_grapple_release",
      "request_grapple_contest", "request_disengage",
      "request_shutdown", "request_boot_up", "request_self_destruct", "request_dismount",
      "request_eject", "request_mount", "request_jockey", "request_jockey_menu",
      "request_shake_off", "request_ride", "request_ride_dismount", "request_reload",
      "request_deploy_drone", "request_deploy_mine", "request_detect_mine",
      "request_disarm_mine", "request_detonate_mine", "request_engage_compcon", "request_take_back_compcon", "request_gm_damage", "request_move",
      "request_end_turn",
    ];
    for (const type of allIntentTypes) {
      const c = classifyIntent(type);
      if (c === "generic") genericByExhaustiveSwitch.add(type);
      if (c === "move") moveByExhaustiveSwitch.add(type);
      if (c === "endTurn") endTurnByExhaustiveSwitch.add(type);
    }
    expect(genericByExhaustiveSwitch).toEqual(new Set(GENERIC_INTENT_TYPES));
    expect(genericByExhaustiveSwitch.size).toBe(6);
    expect(moveByExhaustiveSwitch).toEqual(new Set(["request_move"]));
    expect(endTurnByExhaustiveSwitch).toEqual(new Set(["request_end_turn"]));
  });
});
