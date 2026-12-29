import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Goblin trait Fragile (`goblin_fragile`): "The Goblin receives +1 difficulty on Hull checks and
 * saves."
 *
 * A persistent carrier-self `saveCheckBonus: -1` scoped by `saveScope.stat: "hull"`, the Ace I shape
 * with the sign flipped. lancer-data also carries the trait as a compendium bonus `{ id: "hull",
 * accuracy: -1 }`, which `applyBonus` skips because it has no `val`; this clause is what applies it.
 *
 * Reaches every save/check site that threads the stat: `interpret.ts`'s `force_save`,
 * `contest.ts`'s opposed check (a grapple break), and the structure table's Direct Hit HULL check
 * (`tables.ts` `tableCheck` via `rollSelfCheck`, which withholds it from Meltdown's ENGINEERING
 * check). The `save_ends` re-save passes no stat and strips it (an under-apply).
 */
export default {
  id: "goblin_fragile",
  effects: [modifier({ saveCheckBonus: -1, saveScope: { stat: "hull" } })],
} satisfies OverlayEntry;
