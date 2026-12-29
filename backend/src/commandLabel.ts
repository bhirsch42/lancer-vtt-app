/**
 * `commandLabel` — the **server-side** human prettifier for an applied encounter command. The
 * encounter room emits each successfully-applied authoring/lifecycle command into the game feed as
 * a `system` entry, so the shared COMMS feed shows *everyone's* actions. It runs server-side off
 * the authoritative state precisely so the line fans out to all clients rather than staying local
 * to whoever dispatched it. Pure (no React, no state); the `nameOf` resolver maps a combatant id to
 * its display name off the live encounter state.
 *
 * Resolution outcomes are NOT labelled here — those bridge as rich `ResultCard`s via the separate
 * resolution path; the room only feeds *manual + lifecycle* commands through this (it bypasses the
 * apply path for `apply_resolved`).
 */
import type { EncounterCommand, EncounterLeafCommand } from "@lancer-vtt/domain";

/** A resolver from a combatant id to its display name (off the live encounter state). */
export type NameOf = (id: string) => string;

/**
 * `set_controller`'s three-gesture label — see the switch case for the precedence rule and
 * for why "did the owner change?" is not answerable at this tier. Split out of `leafLabel`
 * only to keep that switch one-return-per-case.
 */
function setControllerLabel(
  c: Extract<EncounterLeafCommand, { type: "set_controller" }>,
  nameOf: NameOf,
): { label: string; detail?: string } {
  const who = nameOf(c.combatantId);
  const ctrl = c.coControllerSlotIds;
  const eyes = c.visibilityGrantSlotIds;
  // An empty list is the explicit revoke-everything value, and reads better as "none" than
  // as an empty bracket pair.
  const list = (slots: string[]): string => (slots.length === 0 ? "none" : slots.join(", "));
  if (ctrl !== undefined) {
    const eyesPart = eyes === undefined ? "" : ` · eyes ${list(eyes)}`;
    return { label: "Control grant", detail: `${who} → ctrl ${list(ctrl)}${eyesPart}` };
  }
  if (eyes !== undefined) return { label: "Visibility grant", detail: `${who} → eyes ${list(eyes)}` };
  return { label: "Reassigned controller", detail: `${who} → ${c.controllerSlotId ?? "GM"}` };
}

/** The human label + optional detail for one leaf (non-batch) command. */
function leafLabel(c: EncounterLeafCommand, nameOf: NameOf): { label: string; detail?: string } {
  switch (c.type) {
    case "add_combatant":
      return { label: "Deployed unit", detail: c.combatant.name };
    case "remove_combatant":
      return { label: "Removed unit", detail: nameOf(c.combatantId) };
    case "set_hp":
      return { label: "Set HP", detail: `${nameOf(c.combatantId)} → ${c.hp}` };
    case "set_heat":
      return { label: "Set heat", detail: `${nameOf(c.combatantId)} → ${c.heat}` };
    case "set_structure":
      return { label: "Set structure", detail: `${nameOf(c.combatantId)} → ${c.structure}` };
    case "set_stress":
      return { label: "Set stress", detail: `${nameOf(c.combatantId)} → ${c.stress}` };
    case "set_burn":
      return { label: "Set burn", detail: `${nameOf(c.combatantId)} → ${c.burn}` };
    case "set_affordance_state":
      return { label: "Set charge", detail: `${nameOf(c.combatantId)} · ${c.key}` };
    case "set_weapon_loaded":
      return { label: c.loaded ? "Reloaded" : "Unloaded", detail: `${nameOf(c.combatantId)} · ${c.weapon}` };
    case "apply_status":
      return { label: "Applied status", detail: `${c.status} · ${nameOf(c.combatantId)}` };
    case "remove_status":
      return { label: "Removed status", detail: `${c.status} · ${nameOf(c.combatantId)}` };
    case "grant_ruling":
      // The COMMS line carries the GM's stated REASON, not just the status name: a player who
      // can see why they got a bane will accept it; an unexplained chip reads as a bug.
      return { label: "GM ruling", detail: `${nameOf(c.combatantId)} · ${c.status} — ${c.ruling.reason}` };
    case "grant_move":
      return { label: "Granted movement", detail: `${nameOf(c.combatantId)} +${c.cells}` };
    case "restore_statuses":
      // Internal inverse of `grant_ruling`; labelled defensively so the switch stays
      // exhaustive. Undo already surfaces through the undo channel, so this rarely shows.
      return { label: "Restored statuses", detail: nameOf(c.combatantId) };
    case "set_combatant_name":
      return { label: "Renamed unit", detail: c.name };
    case "set_concealed":
      // Labelled defensively so `EncounterCommand` stays exhaustive; the feed-bridge
      // suppression for concealed-combatant entries decides whether this line ever
      // actually reaches a player's feed.
      return { label: c.concealed ? "Concealed unit" : "Revealed unit", detail: nameOf(c.combatantId) };
    case "set_disclosure":
      // Labelled defensively so the switch stays exhaustive; a GM disclosure change is as
      // unremarkable to log as a conceal toggle (same "GM adjusting what players see" register).
      return { label: `Set disclosure${c.disclosure ? ` (${c.disclosure})` : ""}`, detail: nameOf(c.combatantId) };
    case "set_token_image":
      return { label: c.image ? "Set token image" : "Cleared token image", detail: nameOf(c.combatantId) };
    case "set_hp_disclosure":
      return { label: c.showEnemyHp ? "Showed enemy HP" : "Hid enemy HP" };
    case "rename_encounter":
      return { label: "Renamed encounter", detail: c.name };
    case "end_combat":
      return { label: "Ended combat" };
    case "reopen_combat":
      return { label: "Resumed combat" };
    case "set_grid_mode":
      return { label: "Set grid mode", detail: c.gridMode };
    case "resize_grid":
      return { label: "Resized board", detail: `${c.width}×${c.height}` };
    case "set_environment":
      return { label: "Set environment", detail: c.environment ?? "none" };
    case "set_ground":
      return { label: "Set ground", detail: c.ground ?? "default" };
    case "set_sitrep":
      return { label: c.sitrep ? "Set sitrep" : "Cleared sitrep", detail: c.sitrep?.type };
    case "edit_combatant_base":
      return { label: "Edited base", detail: nameOf(c.combatantId) };
    case "set_controller":
      // FIELD-AWARE, because one command type carries three different GM gestures
      // (`decisions/0179`): a **re-home** (write the owner of record, and optionally the
      // side), a **control grant** (write the co-list), and a **visibility grant** (write
      // the view list). One label for all three would read "Reassigned controller" in the
      // feed every time a GM merely let a player peek at a unit.
      //
      // **Precedence, and the one thing this tier cannot see.** `controllerSlotId` is a
      // REQUIRED field on the command, so a grant-only command (the CLI's `grant`/`revoke`,
      // the panel's GRANTS row) still carries the current owner verbatim — from the command
      // alone there is no way to tell "re-homed" from "passed the owner through unchanged."
      // (`leafLabel` is pure over the command; the room's `before` state is not in reach of
      // this signature, and by feed time the live state already holds the NEW owner.) So the
      // grants are labelled whenever their optional field is PRESENT, and "Reassigned
      // controller" is the label for the residual case where neither list was touched —
      // which is exactly the re-home gesture and nothing else. When both lists are touched
      // in one command (the GM affordance's default, which sets CTRL and EYES in sync),
      // **the control grant wins the label** and the detail names both halves: driving a
      // unit is the bigger change of the two, and the detail keeps the EYES half visible.
      return setControllerLabel(c, nameOf);
    case "set_door_state":
      return { label: c.open ? "Opened door" : "Shut door", detail: nameOf(c.unit) };
    case "move_token":
      return { label: "Moved unit", detail: nameOf(c.combatantId) };
    case "walk_token":
      return { label: "GM OVERRIDE · moved unit", detail: nameOf(c.combatantId) };
    case "place_token":
      return { label: "Placed unit", detail: nameOf(c.combatantId) };
    case "teleport_token":
      return { label: "Teleported unit", detail: nameOf(c.combatantId) };
    case "stand_up":
      return { label: "Stood up", detail: nameOf(c.combatantId) };
    case "set_terrain":
      return { label: "Painted terrain" };
    case "set_edge":
      return { label: "Edited wall" };
    case "apply_terrain_map":
      return { label: "Loaded map" };
    case "set_room":
      return { label: "Set room", detail: c.room.name };
    case "remove_room":
      return { label: "Removed room" };
    case "add_annotation":
      return { label: "Drew annotation", detail: c.annotation.kind };
    case "remove_annotation":
      return { label: "Erased annotation" };
    case "set_annotation":
      return { label: "Recolored annotation", detail: c.annotation.color };
    case "order_combatants":
      return { label: "Reordered initiative" };
    case "end_round":
      return { label: "Ended round" };
    case "activate_unit":
      return { label: "Activated unit", detail: nameOf(c.combatantId) };
    case "end_turn":
      return { label: "Ended turn", detail: nameOf(c.combatantId) };
    // `stamp_activated`/`unstamp_activated` are system-issued, folded into a Dismount/Eject/Mount
    // resolution batch applied via `this.history.applyCommand` directly — they never reach
    // `onApplied` (which resolution batches bypass, like `apply_resolved`/`spend_action`).
    // Labelled defensively so the switch stays exhaustive.
    case "stamp_activated":
      return { label: "Stamped activated", detail: nameOf(c.combatantId) };
    case "unstamp_activated":
      return { label: "Unstamped activated", detail: nameOf(c.combatantId) };
    case "apply_resolved":
      return { label: "Resolved", detail: c.kind };
    case "spend_action":
      return { label: "Spent action" };
    case "spend_reaction":
      return { label: "Braced", detail: nameOf(c.combatantId) };
    case "record_move_reaction_decline":
      return { label: "Declined reaction", detail: `${nameOf(c.watcherId)} → ${nameOf(c.moverId)}` };
    case "set_split_move":
      return c.split !== undefined
        ? { label: "Held for Covering Fire", detail: `${nameOf(c.split.moverId)} ← ${nameOf(c.split.shooterId)}` }
        : { label: "Released held move" };
    case "boost":
      return { label: "Boosted", detail: nameOf(c.combatantId) };
    case "grant_overcharge":
      return { label: "Overcharged", detail: nameOf(c.combatantId) };
    case "grant_action_allowance":
      return { label: "Initiative", detail: nameOf(c.combatantId) };
    case "open_attack":
      return { label: c.action === "barrage" ? "Barrage" : c.action === "full_tech" ? "Full Tech" : "Skirmish", detail: nameOf(c.combatantId) };
    case "close_attack":
      return { label: "Ended attack", detail: nameOf(c.combatantId) };
    case "convert_barrage_to_skirmish":
      return { label: "Barrage became Skirmish", detail: nameOf(c.combatantId) };
    case "prepare":
      return { label: "Prepared", detail: `${c.held.readiedActionId} · ${nameOf(c.combatantId)}` };
    case "drop_prepare":
      return { label: "Dropped prepare", detail: nameOf(c.combatantId) };
    case "spend_action_use":
      return { label: "Used action", detail: `${c.actionId} · ${nameOf(c.combatantId)}` };
    // Internal inverse-only commands — never user-issued, but label them defensively.
    case "restore_combatant":
    case "restore_combatant_base":
    case "restore_pos":
    case "restore_stand":
    case "set_activation":
    case "restore_budget":
    case "restore_door_state":
      return { label: c.type };
  }
}

/**
 * The human-readable label + optional detail for an encounter command. A `batch`
 * (a tile stroke / wall run) is summarised from its children (kind + count); a leaf
 * goes through {@link leafLabel}. Pure — the feed's single source of command text.
 */
export function commandLabel(command: EncounterCommand, nameOf: NameOf): { label: string; detail?: string } {
  if (command.type === "batch") {
    const children = command.commands;
    const n = children.length;
    const first = children[0];
    if (first && first.type === "set_terrain") return { label: "Painted terrain", detail: `${n} cell${n === 1 ? "" : "s"}` };
    if (first && first.type === "set_edge") return { label: "Edited walls", detail: `${n} edge${n === 1 ? "" : "s"}` };
    return { label: "Batch", detail: `${n} change${n === 1 ? "" : "s"}` };
  }
  return leafLabel(command, nameOf);
}
