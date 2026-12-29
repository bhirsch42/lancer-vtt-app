import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Barbarossa trait Slow (`barbarossa_slow`): "The Barbarossa receives +1 difficulty on Agility
 * checks and saves."
 *
 * A persistent carrier-self `saveCheckBonus: -1` scoped to the agility stat, the Drake's Slow.
 * lancer-data 4.0.5 writes this one as `{ id: "agility", val: -1 }` where the Drake's identical
 * trait writes `accuracy: -1`. Its prose, the Drake twin and the core book all say Difficulty, so
 * this is an upstream typo under `decisions/0122`'s exception. The `val` is inert (no stat reads an
 * `agility` bonus id); this clause is what applies the trait.
 */
export default {
  id: "barbarossa_slow",
  effects: [modifier({ saveCheckBonus: -1, saveScope: { stat: "agility" } })],
} satisfies OverlayEntry;
