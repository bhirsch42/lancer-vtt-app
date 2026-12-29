import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Neurolink Targeting (`cb_neurolink_targeting`): "Your ranged weapons gain +3 Range."
 *
 * No clauses: `ModifierContribution` has no range facet, and a permanent range bonus belongs at
 * spawn. `resolvePilotRangeBonus` (`packages/rules/src/encounter/spawn/loadoutFreeze.ts`) sums
 * the held bonuses' `{ id: "range", range_types: ["Range"] }` rows and folds them onto each frozen
 * weapon's Range band (Threat is left alone), which the attack-range gate then reads
 * (`decisions/0107` D2).
 */
export default {
  id: "cb_neurolink_targeting",
  effects: [],
} satisfies OverlayEntry;
