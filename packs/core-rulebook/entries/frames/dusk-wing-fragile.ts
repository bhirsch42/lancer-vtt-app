import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Dusk Wing trait Fragile (`dusk_wing_fragile`): "The Dusk Wing receives +1 difficulty on Hull checks and saves."
 *
 * A persistent carrier-self `saveCheckBonus: -1` scoped to the hull stat. lancer-data carries it as a compendium bonus `{ id: "hull", accuracy: -1 }`, which `applyBonus` skips (see `Bonus.val` in
 * `packages/rules/src/bonus.ts`); this clause is what applies it. Same shape as `goblin_fragile`.
 */
export default {
  id: "dusk_wing_fragile",
  effects: [modifier({ saveCheckBonus: -1, saveScope: { stat: "hull" } })],
} satisfies OverlayEntry;
