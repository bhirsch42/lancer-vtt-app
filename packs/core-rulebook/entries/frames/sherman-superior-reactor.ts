import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Sherman trait Superior Reactor (`sherman_superior_reactor`): "The Sherman gains +1 accuracy on
 * Engineering checks and saves."
 *
 * A persistent carrier-self `saveCheckBonus: 1` scoped to the engineering stat.
 * lancer-data 4.0.5 writes it as `{ id: "engineering", val: 1 }` where the other "+1 Accuracy on <HASE>
 * checks and saves" bonuses write `accuracy`. Its prose and the core book both say Accuracy, so
 * this is an upstream typo under `decisions/0122`'s exception. The `val` is inert (no stat reads
 * a `engineering` bonus id); this clause is what applies the trait.
 */
export default {
  id: "sherman_superior_reactor",
  effects: [modifier({ saveCheckBonus: 1, saveScope: { stat: "engineering" } })],
} satisfies OverlayEntry;
