import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Blackbeard trait Exposed Reactor (`blackbeard_exposed_reactor`): "The Blackbeard receives +1 Difficulty on ENGINEERING checks and saves."
 *
 * A persistent carrier-self `saveCheckBonus: -1` scoped to the engineering stat. lancer-data carries it as a compendium bonus `{ id: "engineering", accuracy: -1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "blackbeard_exposed_reactor",
  effects: [modifier({ saveCheckBonus: -1, saveScope: { stat: "engineering" } })],
} satisfies OverlayEntry;
