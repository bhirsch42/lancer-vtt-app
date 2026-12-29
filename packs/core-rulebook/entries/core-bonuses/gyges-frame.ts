import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Gyges Frame (`cb_gyges_frame`): "You gain +1 Accuracy on all Hull checks and saves and +1 Threat with all melee weapons."
 *
 * The Accuracy half: a persistent carrier-self `saveCheckBonus: 1` scoped to the hull stat. The +1 Threat half is a `val` range bonus applied at spawn, not here. lancer-data carries the Accuracy half as a compendium bonus `{ id: "hull", accuracy: 1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "cb_gyges_frame",
  effects: [modifier({ saveCheckBonus: 1, saveScope: { stat: "hull" } })],
} satisfies OverlayEntry;
