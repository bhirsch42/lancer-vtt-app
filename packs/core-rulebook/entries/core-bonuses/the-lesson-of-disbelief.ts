import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * The Lesson of Disbelief (`cb_the_lesson_of_disbelief`): "You gain +1 accuracy on Systems checks and saves, and +2 E-Defense."
 *
 * The Accuracy half: a persistent carrier-self `saveCheckBonus: 1` scoped to the systems stat. The +2 E-Defense is a `val` bonus applied by `compute.ts`. lancer-data carries the Accuracy half as a compendium bonus `{ id: "systems", accuracy: 1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "cb_the_lesson_of_disbelief",
  effects: [modifier({ saveCheckBonus: 1, saveScope: { stat: "systems" } })],
} satisfies OverlayEntry;
