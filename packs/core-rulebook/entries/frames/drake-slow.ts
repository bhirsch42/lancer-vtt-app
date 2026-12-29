import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Drake trait Slow (`drake_slow`): "The Drake receives +1 difficulty on Agility checks and saves."
 *
 * A persistent carrier-self `saveCheckBonus: -1` scoped to the agility stat. lancer-data carries it as a compendium bonus `{ id: "agility", accuracy: -1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "drake_slow",
  effects: [modifier({ saveCheckBonus: -1, saveScope: { stat: "agility" } })],
} satisfies OverlayEntry;
