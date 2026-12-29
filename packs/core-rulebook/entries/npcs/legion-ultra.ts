import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Legion (Ultra template, optional Trait), Core p.323: "[rules text omitted]
 * ."
 *
 * The E-Defense half is the fixture's `{ id: "edef", val: 4 }`, folded at spawn. The Accuracy half,
 * `{ id: "tech_attack", accuracy: 1 }`, moves a roll, so it rides here as the Goblin's Liturgicode
 * does: `attackerAccuracy` on the carrier's own tech attacks.
 */
export default {
  id: "npcf_legion_ultra",
  effects: [{ kind: "modifier", match: { family: "attack", tech: true }, mod: { attackerAccuracy: 1 } }],
} satisfies OverlayEntry;
