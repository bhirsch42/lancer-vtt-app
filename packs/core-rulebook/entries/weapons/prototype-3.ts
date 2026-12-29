import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Prototype Weapon III (`mw_prototype_3`), Engineer rank 3's integrated weapon: Main, 1d6+4
 * Variable, Threat 1 / Range 10, Limited [2d6], Overkill. "When you install it, or during a Full
 * Repair, you may choose a new weapon type, damage type, and either Threat 1 (melee) or Range 10
 * (all other types). Additionally, each time you perform a Full Repair, reroll 2d6 to determine
 * this weapon's Limited uses and choose two: Tweaked Optics: Your prototype weapon always gains +1
 * Accuracy on attacks. Tweaked Computer: Your prototype weapon is Smart. Stripped reactor
 * shielding: Each time you attack with your prototype weapon, you may choose – at the cost of 2
 * Heat – to attack with one of the following options, depending on its weapon type: Ranged weapon:
 * Cone 3, Line 5, or [Blast 1, Range 10]. Melee weapon: Burst 1."
 *
 * No clauses: the Full Repair settings are the mech's roster record (`MechData.prototype`, set by
 * `set_mech_prototype` / `lvtt roster prototype`), frozen onto this weapon at spawn by
 * `applyPrototypeConfig` (`packages/rules/src/encounter/spawn/prototype.ts`): the Limited roll,
 * Tweaked Optics as +1 Accuracy, Tweaked Computer as Smart, Stripped Reactor Shielding as four
 * alternate firing profiles at +2 heat each (picked with `--profile`). The base weapon is
 * engine-native, as for `mw_prototype_1`. Without a roster record the Limited uses read the
 * frozen minimum, 2.
 */
export default {
  id: "mw_prototype_3",
  effects: [],
} satisfies OverlayEntry;
