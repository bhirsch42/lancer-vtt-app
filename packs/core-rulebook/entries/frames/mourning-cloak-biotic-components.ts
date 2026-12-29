import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mourning Cloak trait Biotic Components (`mourning_cloak_biotic_components`): "The Mourning
 * Cloak gains +1 accuracy on Agility checks and saves."
 *
 * A persistent carrier-self `saveCheckBonus: 1` scoped to the agility stat.
 * lancer-data 4.0.5 writes it as `{ id: "agility", val: 1 }` where the other "+1 Accuracy on <HASE>
 * checks and saves" bonuses write `accuracy`. Its prose and the core book both say Accuracy, so
 * this is an upstream typo under `decisions/0122`'s exception. The `val` is inert (no stat reads
 * a `agility` bonus id); this clause is what applies the trait.
 */
export default {
  id: "mourning_cloak_biotic_components",
  effects: [modifier({ saveCheckBonus: 1, saveScope: { stat: "agility" } })],
} satisfies OverlayEntry;
