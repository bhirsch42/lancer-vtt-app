import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * External Batteries (`ms_external_batteries`): "Weapons that deal any energy gain +5 RANGE if they
 * are ranged or +1 THREAT if they are melee. When you take any structure damage, this system is
 * destroyed and you take 1d6 AP explosive damage from the explosion. This damage can't be prevented
 * or reduced in any way."
 *
 * - The weapon half freezes at spawn off the system's own `range` rows
 *   (`spawn/loadoutFreeze.ts`'s `resolveScopedRangeBonuses`), not a clause.
 * - The explosion rides the referee's track observer: losing Structure (`track_damage`,
 *   `track: "structure"`) destroys the system and deals 1d6 explosive to the mech, `irreducible`
 *   (no Armor, Resistance, Immunity or Intercede). A destroyed system gathers no clauses, so it
 *   goes off once. The frozen range bonus stays on the weapons after it is destroyed.
 */
export default {
  id: "ms_external_batteries",
  effects: [
    {
      kind: "triggered",
      on: "track_damage",
      match: { family: "track_damage", track: "structure" },
      effect: [
        { op: "destroy_system", system: "ms_external_batteries" },
        { op: "roll", count: 1, sides: 6, threshold: 1, bind: "batteries", on_hit: [{ op: "damage", amount: { rolled: "batteries" }, dtype: "explosive", ap: true, irreducible: true, target: "self" }] },
      ],
    },
  ],
} satisfies OverlayEntry;
