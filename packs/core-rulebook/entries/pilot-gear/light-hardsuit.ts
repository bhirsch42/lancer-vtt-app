import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Light Hardsuit (armor): no rules text beyond its stat block (`pilot_gear.json`): pilot_hp +3,
 * and evasion 10, E-Defense 10, speed 4 (replace). Tag `tg_personal_armor`.
 *
 * Construction lane, so `effects: []`: `collectPilotGearBonuses`/`computePilotStats`
 * (`packages/rules/src/compute.ts`) fold the item's `bonuses` into the pilot's stats, pinned by
 * `compute.test.ts` ("Light Hardsuit", which checks replace is not additive: evasion 10, not 20).
 * `ModifierContribution` has no pilot-stat facets, and a modifier here would double-apply.
 * Personal Armor's one-at-a-time rule is the armor category's cap of 1 (`max_pilot_armor`,
 * `packages/domain/src/pilotGear.ts`), enforced by the roster reducer.
 */
export default {
  id: "pg_light_hardsuit",
  effects: [],
} satisfies OverlayEntry;
