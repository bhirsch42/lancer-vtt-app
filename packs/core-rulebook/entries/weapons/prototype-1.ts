import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Prototype Weapon I (`mw_prototype_1`), Engineer rank 1's integrated weapon: Main, 1d6+2 Variable,
 * Threat 1 / Range 10, Limited [1d6+2], Overkill. "When you install it, or during a Full Repair,
 * you may choose a new weapon type, damage type, and either Threat 1 (melee) or Range 10 (all
 * other types). Additionally, each time you perform a Full Repair, reroll 1d6+2 to determine this
 * weapon's Limited uses."
 *
 * No clauses: everything is engine-native or roster-lane.
 * - `spawnMech`'s talent-integrated grant freezes it into `base.weapons` as `integrated:0`.
 * - Overkill and Limited ride the frozen `WeaponProfile`.
 * - The Full Repair picks are the mech's roster record (`MechData.prototype`, set by
 *   `set_mech_prototype`: `lvtt roster prototype`, or the MECH sheet's PROTOTYPE WEAPON block in
 *   EDIT), frozen by `applyPrototypeConfig` (`packages/rules/src/encounter/spawn/prototype.ts`):
 *   the weapon type with its reach (Melee: Threat 1, else Range 10), the damage type, and the
 *   Limited roll (`limitedUses`). With no damage type recorded, the Variable type is the engine's
 *   per-attack pick (`resolveVariableDamageType`, `resolve/attackPreRoll.ts`).
 * - Without a recorded Limited roll, `tagVal` truncates the `"1d6+2"` Limited value with
 *   `parseInt`, so the weapon gets 1 charge (the sheet's block says so).
 */
export default {
  id: "mw_prototype_1",
  effects: [],
} satisfies OverlayEntry;
