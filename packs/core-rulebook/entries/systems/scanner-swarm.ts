import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Scanner Swarm (`ms_scanner_swarm`): "You gain +1 accuracy on tech attacks against adjacent
 * characters."
 *
 * A system-carried +1 `attackerAccuracy` on tech attacks, gated on
 * `adjacent_to { who: "self", relativeTo: "target" }`, read off the live map (an unplaced
 * combatant reads false).
 */
export default {
  id: "ms_scanner_swarm",
  effects: [modifier({ attackerAccuracy: 1 }, { match: { tech: true }, when: { op: "adjacent_to", who: "self", relativeTo: "target" } })],
} satisfies OverlayEntry;
