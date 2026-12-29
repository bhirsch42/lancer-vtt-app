import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Set Damage Type (hidden tag): a builder marker for weapons with a player-selected damage type.
 * Every carrier also has `damage[0].type = variable`, and the fire-time damage-type prompt reads
 * that field, not the tag, so nothing rides the tag.
 *
 * The pick itself is roster-lane (developer ruling 2026-10-10): a pilot weapon's (the Signatures)
 * is `PilotData.gearDamageTypes` (`set_pilot_gear_damage_type`: the PILOT sheet's EDIT, or
 * `lvtt roster gear-damage`), the Engineer prototype's `MechData.prototype.damageType`. The spawn
 * freezes it over `variable`, so the attack asks nothing; unpicked, the prompt stays.
 */
export default {
  id: "tg_set_damage_type",
  effects: [],
} satisfies OverlayEntry;
