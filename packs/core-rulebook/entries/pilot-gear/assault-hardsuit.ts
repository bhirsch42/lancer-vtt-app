import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Assault Hardsuit (armor): no rules text beyond its stat block (`pilot_gear.json`): pilot_hp +3,
 * pilot_armor +1, and evasion 8, E-Defense 8, speed 4 (replace). Tag `tg_personal_armor`.
 *
 * Construction lane, so `effects: []`: `collectPilotGearBonuses`/`computePilotStats`
 * (`packages/rules/src/compute.ts`) fold the item's `bonuses` into the pilot's stats, pinned by
 * `compute.test.ts` ("Assault Hardsuit: armor 1"). `ModifierContribution` has no pilot-stat facets,
 * and a modifier here would double-apply.
 */
export default {
  id: "pg_assault_hardsuit",
  effects: [],
} satisfies OverlayEntry;
