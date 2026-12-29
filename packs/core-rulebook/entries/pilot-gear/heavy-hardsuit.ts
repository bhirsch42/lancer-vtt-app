import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Heavy Hardsuit (armor): no rules text beyond its stat block (`pilot_gear.json`): pilot_hp +3,
 * pilot_armor +2, and evasion 6, E-Defense 8, speed 3 (replace). Tag `tg_personal_armor`.
 *
 * Construction lane, so `effects: []`: `collectPilotGearBonuses`/`computePilotStats`
 * (`packages/rules/src/compute.ts`) fold the item's `bonuses` into the pilot's stats, pinned by
 * `compute.test.ts` ("Heavy Hardsuit: armor 2"). `ModifierContribution` has no pilot-stat facets,
 * and a modifier here would double-apply.
 */
export default {
  id: "pg_heavy_hardsuit",
  effects: [],
} satisfies OverlayEntry;
