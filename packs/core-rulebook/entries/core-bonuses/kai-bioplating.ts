import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Kai Bioplating (`cb_kai_bioplating`): "You gain +1 Accuracy on all Agility checks and saves; additionally, you climb and swim at normal speed, ignore difficult terrain, …"
 *
 * The Accuracy half: a persistent carrier-self `saveCheckBonus: 1` scoped to the agility stat. The movement half is not modeled here. lancer-data carries the Accuracy half as a compendium bonus `{ id: "agility", accuracy: 1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "cb_kai_bioplating",
  effects: [modifier({ saveCheckBonus: 1, saveScope: { stat: "agility" } })],
} satisfies OverlayEntry;
