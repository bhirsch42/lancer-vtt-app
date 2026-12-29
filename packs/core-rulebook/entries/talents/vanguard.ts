import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Vanguard rank 1 (Handshake Etiquette):** "Gain +1 Accuracy when using CQB weapons to attack
 * targets within Range 3" (lancer-data: `frequency: "1/round"`).
 *
 * A CQB-matched accuracy modifier gated on `range_to { who: "target", relativeTo: "self", max: 3 }`
 * (the live map; an unplaced combatant reads false), with a 1/round `consumeResourceOnApply` on the
 * `mod`.
 *
 * **Vanguard rank 2 (See-Through Seeker):** "As long as you have line of sight, you ignore both soft
 * and hard cover when using CQB weapons to attack targets within Range 3." The same gate with no
 * cap (RAW gives none), granting the attacker-side `ignoreCover` facet: the attack drops the cover
 * term the cover fold settled (`resolve/attack.ts`). Line of sight needs no separate gate: an
 * attack without it is refused before it resolves.
 */
const cqbWithinRange3 = {
  when: { op: "range_to", who: "target", relativeTo: "self", max: 3 },
  match: { weaponType: "CQB" },
} as const;

const rank1 = {
  id: "t_vanguard:1",
  effects: [modifier({ attackerAccuracy: 1, consumeResourceOnApply: { key: "t_vanguard:1", max: 1 } }, cqbWithinRange3)],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_vanguard:2",
  effects: [modifier({ ignoreCover: true }, cqbWithinRange3)],
} satisfies OverlayEntry;

export default [rank1, rank2];
