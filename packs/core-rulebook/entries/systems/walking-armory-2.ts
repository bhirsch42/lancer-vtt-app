import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Ammo Case II (`ms_walking_armory_2`), Limited 6, the rank-2 Walking Armory talent item: "1/turn,
 * when you attack with a Main ranged weapon, you may expend charges to apply one of the following
 * effects to your attack at the listed cost." THUMPER, SHOCK and MAG cost 1 charge; HELLFIRE,
 * JAGER and SABOT (lancer-data `ammo[].cost: 2`) cost 2.
 *
 * No clauses. The ammo effects live on the talent entries `t_walking_armory:1` and `:2`
 * (`entries/talents/walking-armory.ts`), which a rank-2 pilot carries beside this system; the
 * system gather is live at the attack fold, so re-authoring them here would fire them twice. The
 * charges are this system's Limited 6 pool, frozen at spawn (`freezeLimitedSystemPools`), and the
 * talent's ammo pick expends them (`expend_charges`).
 */
export default {
  id: "ms_walking_armory_2",
  effects: [],
} satisfies OverlayEntry;
