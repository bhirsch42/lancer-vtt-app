import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Goblin trait Liturgicode (`goblin_liturgicode`): "The Goblin gains +1 accuracy on tech attacks."
 *
 * A frame-carried +1 `attackerAccuracy` matched on `tech: true`, the Scanner Swarm shape without its
 * adjacency gate. lancer-data also carries the trait as a compendium bonus `{ id: "tech_attack",
 * accuracy: 1 }`, which `applyBonus` skips because it has no `val`; this clause is what applies it.
 */
export default {
  id: "goblin_liturgicode",
  effects: [modifier({ attackerAccuracy: 1 }, { match: { tech: true } })],
} satisfies OverlayEntry;
