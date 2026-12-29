import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Armory-Sculpted Chassis (`cb_armory_sculpted_chassis`): "You gain +1 accuracy on all Engineering checks and saves. When you Overcharge, you gain soft cover until the start of your next turn."
 *
 * The Accuracy half: a persistent carrier-self `saveCheckBonus: 1` scoped to the engineering stat. The Overcharge soft cover is not modeled here. lancer-data carries the Accuracy half as a compendium bonus `{ id: "engineering", accuracy: 1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "cb_armory_sculpted_chassis",
  effects: [modifier({ saveCheckBonus: 1, saveScope: { stat: "engineering" } })],
} satisfies OverlayEntry;
