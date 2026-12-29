import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Supreme Melee (Ultra template, optional Trait, Free Action), Core p.323: "[rules text omitted]
 *
 *
 *
 *  Accuracy half (the fixture's `{ id: "melee", accuracy: 1 }`) is `attackerAccuracy` on the
 * carrier's melee attacks, `{ ranged: false, tech: false }` (a tech attack is not ranged either).
 *
 * Not automated: the free 1/turn Grapple, Ram or melee attack. The fixture's `actions[0]` freezes as
 * the `npcf_supreme_melee_ultra:0` row, which has no clause here, so it reads "GM adjudicates" and
 * the GM grants the free action by hand.
 */
export default {
  id: "npcf_supreme_melee_ultra",
  effects: [{ kind: "modifier", match: { family: "attack", ranged: false, tech: false }, mod: { attackerAccuracy: 1 } }],
} satisfies OverlayEntry;
